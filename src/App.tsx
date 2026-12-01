import { useState, useRef, useEffect, useCallback, useMemo, lazy, Suspense } from "react";
import { AudioLines, BriefcaseBusiness, ChevronDown, Clock, Code2, Download, Keyboard, Minimize2, Monitor, MousePointer2, Settings, UserRound, Zap } from "lucide-react";
import { WorkspaceNavigation, workspaceViews, type WorkspaceView } from "./components/workspace/WorkspaceNavigation";
import { WorkspaceHeader, type WorkspaceAction } from "./components/workspace/WorkspaceHeader";
import { WorkspaceWelcome } from "./components/workspace/WorkspaceWelcome";
import { WorkspaceComposer } from "./components/workspace/WorkspaceComposer";
import {
  LazyCodeEditorPanel as CodeEditorPanel, LazyExportDialog as ExportDialog,
  LazyReviewDialog as ReviewDialog, LazySessionList as SessionList,
  LazySettingsPanel as SettingsPanel, LazyShortcutSettingsPanel as ShortcutSettingsPanel, LoadingFallback,
} from "./components/lazy/LazyFeatureGateway";
const KnowledgeBasePanel = lazy(() =>
  import("./components/KnowledgeBasePanel").then(m => ({ default: m.KnowledgeBasePanel }))
);
const MemoryManagementPanel = lazy(() =>
  import("./components/MemoryManagementPanel").then(m => ({ default: m.MemoryManagementPanel }))
);
import CompactView from "./components/CompactView";
import { MessageContent } from "./components/MessageContent";
import { MessageCitations } from "./components/MessageCitations";
import { FriendlyErrorCard } from "./components/FriendlyErrorCard";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { recognizeSpeech, getSpeechErrorMessage } from "./services/speechRecognition";
import {
  buildScreenshotFollowUpPrompt,
  SCREENSHOT_ANALYSIS_PROMPT,
  cancelStreamRequest,
  sendToQwenStreamWithImage,
  sendStream,
  buildContextHistory,
  normalizePlainText,
} from "./services/aiChat";
import { loadConfig, saveConfig, PromptMode, getPromptMode, QuestionTiming, type AppConfig, type InterviewBackground } from "./store/config";
import { bootstrap } from "./bootstrap/bootstrapCoordinator";
import { createLogger } from "./services/logger";
import { InterviewSetupDialog } from './components/InterviewSetupDialog';
import { cleanupHoverRestore, togglePassthrough, cleanupPassthrough, toggleCompactMode, saveWindowBounds, setCompactMode, isCompactMode, isPassthroughEnabled, setPassthrough, minimizeToRightDock } from './services/windowManager';
import { saveMessage, updateSessionTitle, getSessionMessages, listSessions, deleteSession, searchSessions, endInterview, Session } from './services/sessionManager';
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from '@tauri-apps/api/window';
import { errorClassifier } from './services/errorClassifier';
import { useNetworkResilience, getWaitingHint } from './store/networkResilience';
import { useCodeEditor } from './store/codeEditor';
import { codeDetector } from './services/codeDetector';
import { buildInterviewerRequestText } from './services/interviewFlow';
import { MessageSearchBar } from './components/MessageSearchBar';
import { useMessageSearch } from './store/messageSearch';
import { useRagStore } from './store/rag';
import { ragService, type CitationMetadata } from './services/ragService';
import {
  resolveChatRetrievalContext,
} from './services/chatRetrieval';
import { triggerAssistantMemoryExtraction } from './services/memoryExtraction';
import {
  buildContinueGenerationPlan,
  buildRetryMessagePlan,
  findSourceUserMessage,
  type ChatReplayMessage,
} from './services/chatReplay';
import {
  perfCoreUiReady,
  perfScreenshotStart,
  perfScreenshotCaptureDone,
  perfScreenshotWindowCreated,
  perfScreenshotComplete,
  perfScreenshotCancelled,
  perfScreenshotError,
} from "./services/perf/perfInstrumentation";

// 消息类型定义
interface Message extends ChatReplayMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  /** 新增：消息是否完整生成 */
  isComplete?: boolean;
  /** 新增：中断原因 */
  interruptReason?: 'user_abort' | 'error' | 'timeout' | 'network';
  /** 用户回答该问题所用时间 (ms)，仅用于面试官模式 */
  responseTimeMs?: number;
}

interface RequestAssistantReplyOptions {
  assistantId?: string;
  userMessageId?: string;
  imageBase64?: string;
  responseTimeMs?: number;
  baseMessages?: Message[];
  persistUserMessage?: boolean;
  /** 省略时沿用当前会话。显式 null 让开场白创建新会话，避免读到旧的 React 状态。 */
  sessionId?: string | null;
  retrievalQuery?: string;
  fallbackCitations?: CitationMetadata[];
  existingAssistantContentPrefix?: string;
  /** 调用方已预加载的配置，传入后避免重复跨 IPC 读盘 */
  prefetchedConfig?: AppConfig;
}

interface ScreenshotContext {
  imageBase64: string;
  debugPath: string;
  createdAt: number;
}

interface ScreenCaptureResult {
  source_path: string;
  screen_x: number;
  screen_y: number;
  logical_width: number;
  logical_height: number;
  physical_width: number;
  physical_height: number;
}

interface ScreenshotCompletePayload {
  imageData: number[];
  debugPath: string;
}

// 生成唯一 ID
const generateId = () => Math.random().toString(36).substring(2, 9);

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${generateId()}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, Math.min(index + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

// 注意：getSpeechErrorMessage 现在从 speechRecognition.ts 导入

// 将 finishReason 转换为 interruptReason
function getInterruptReason(finishReason?: string): Message['interruptReason'] {
  if (!finishReason) return 'error';
  if (finishReason === 'user_abort') return 'user_abort';
  if (finishReason === 'timeout') return 'timeout';
  if (finishReason === 'interrupted') return 'network';
  if (finishReason === 'error') return 'error';
  return undefined;
}

async function getKnowledgeReadyState(): Promise<boolean | null> {
  try {
    const knowledgeBases = await ragService.listKnowledgeBases();
    const candidateBases = knowledgeBases.filter((base) => base.documentCount > 0);
    if (candidateBases.length === 0) {
      return false;
    }

    const documentLists = await Promise.all(
      candidateBases.map((base) => ragService.listKnowledgeDocuments(base.id)),
    );

    return documentLists.some((documents) =>
      documents.some((document) => document.indexState === 'ready'),
    );
  } catch (error) {
    log.warn('检查知识库索引状态失败，将按未知状态降级:', error);
    return null;
  }
}

const log = createLogger('App');

function App() {
  const desktop = isTauri();
  // 网络韧性状态管理
  const networkResilience = useNetworkResilience();
  
  // 消息搜索状态管理
  const messageSearch = useMessageSearch();
  
  // 代码编辑器状态
  const codeEditor = useCodeEditor();
  const {
    refreshKnowledgeBases,
    clearError: clearRagError,
  } = useRagStore();

  // 穿透模式状态
  const [passthroughActive, setPassthroughActive] = useState(false);

  // 紧凑模式状态
  const [compactMode, setCompactModeState] = useState(false);

  // 记录核心UI渲染完成
  useEffect(() => {
    perfCoreUiReady();
  }, []);

  // 消息列表状态
  // 欢迎页只负责选择练习题，不把引导文案放入搜索、导出或模型上下文。
  const [messages, setMessages] = useState<Message[]>([]);

  // 输入框状态
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  
  // 是否正在生成回复
  const [isGenerating, setIsGenerating] = useState(false);

  // 最近一次截图上下文
  const [latestScreenshotContext, setLatestScreenshotContext] = useState<ScreenshotContext | null>(null);
  
  // 当前会话 ID（延迟创建：首次发送消息时才创建）
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  
  // 当前视图：主界面 | 设置页面 | 快捷键设置 | 会话历史 | 知识库
  const [currentView, setCurrentView] = useState<WorkspaceView>('main');
  
  // 加载历史和面试背景都跨 IPC；切页或新建后，旧请求不能重新打开刚离开的页面。
  const viewRevision = useRef(0);
  const changeView = useCallback((view: WorkspaceView) => {
    viewRevision.current += 1;
    setCurrentView(view);
  }, []);
  const returnToWorkspace = useCallback(() => changeView('main'), [changeView]);
  const historyQueryRevision = useRef(0);

  // 会话列表状态
  const [sessions, setSessions] = useState<Session[]>([]);
  
  // 导出对话框状态
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  
  // 复盘对话框状态
  const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
  const [reviewSessionId, setReviewSessionId] = useState<string | null>(null);
  const [reviewSessionTitle, setReviewSessionTitle] = useState('');
  
  // 面试状态
  const [isInterviewStarted, setIsInterviewStarted] = useState(false);
  const [isInterviewEnded, setIsInterviewEnded] = useState(false);
  
  // 面试设置对话框
  const [setupBackground, setSetupBackground] = useState<InterviewBackground | null>(null);
  const openInterviewSetup = async () => {
    const revision = ++viewRevision.current;
    const { interviewBackground } = await loadConfig();
    if (revision === viewRevision.current) setSetupBackground(interviewBackground);
  };
  // 当前面试的 JD 和简历（用于复盘功能）
  const [_interviewJd, setInterviewJd] = useState('');
  const [_interviewResume, setInterviewResume] = useState('');
  const [_interviewCompany, setInterviewCompany] = useState('');
  const [_interviewPosition, setInterviewPosition] = useState('');
  // 每题计时（用于复盘功能）
  const [questionTimings, setQuestionTimings] = useState<QuestionTiming[]>([]);
  const [currentQuestionAskedAt, setCurrentQuestionAskedAt] = useState<number | null>(null);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  // 实时计时器显示
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  
  // Prompt 模式状态
  const [promptMode, setPromptMode] = useState<PromptMode>('assistant');
  const modeSelected = useRef(false);
  const selectPromptMode = (mode: PromptMode) => {
    modeSelected.current = true;
    setPromptMode(mode);
  };
  
  // 会话恢复/切换时间戳（用于上下文隔离）
  const [sessionResumeTimestamp, setSessionResumeTimestamp] = useState<number>(Date.now());
  
  // 最近一条 AI 消息完成的标记（用于触发面试计时等 side effect）
  const [lastCompletedMessageId, setLastCompletedMessageId] = useState<string | null>(null);
  
  // 录音状态
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  
  // 滚动引用
  const scrollRef = useRef<HTMLDivElement>(null);
  
  // 智能滚动控制：用户手动向上滚动时暂停自动滚动
  // 使用 ref 同步存储状态，避免 React 异步更新导致的竞态问题
  const autoScrollEnabledRef = useRef(true);
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(true);
  // 智能路由：session 级降级模型集合，key = `${provider}:${model}`
  const [degradedModels, setDegradedModels] = useState<Set<string>>(new Set());
  const scrollCooldownRef = useRef<number>(0); // 冷却时间戳
  
  // 同步更新 ref 和 state
  const updateAutoScroll = useCallback((enabled: boolean) => {
    autoScrollEnabledRef.current = enabled;
    setAutoScrollEnabled(enabled);
    // 禁用自动滚动时设置冷却时间（1秒内不自动恢复）
    if (!enabled) {
      scrollCooldownRef.current = Date.now() + 1000;
    }
  }, []);
  
  // 用于快捷键回调的函数引用
  const toggleRecordingRef = useRef<() => void>(() => {});
  const handleSendRef = useRef<() => void>(() => {});
  const handleScreenshotRef = useRef<() => void>(() => {});
  const activeStreamRequestRef = useRef<{ requestId: string; assistantId: string } | null>(null);
  const locallyCancelledRequestIdsRef = useRef<Set<string>>(new Set());

  // 紧凑模式切换处理函数
  const handleToggleCompactMode = useCallback(async () => {
    const newState = await toggleCompactMode();
    setCompactModeState(newState);
  }, []);

  const updateAssistantMessage = useCallback((assistantId: string, content: string) => {
    setMessages((prev) =>
      prev.map((message) =>
        message.id === assistantId ? { ...message, content } : message,
      ),
    );
  }, []);

  const updateAssistantCitations = useCallback(
    (assistantId: string, citations?: CitationMetadata[]) => {
      setMessages((prev) =>
        prev.map((message) =>
          message.id === assistantId ? { ...message, citations } : message,
        ),
      );
    },
    [],
  );

  const appendAssistantChunk = useCallback((assistantId: string, content: string) => {
    setMessages((prev) =>
      prev.map((message) =>
        message.id === assistantId
          ? { ...message, content: message.content + content }
          : message,
      ),
    );
  }, []);

  const buildRequestTextByMode = useCallback((
    answer: string,
    baseMessages: Message[],
  ) => {
    if (promptMode !== 'interviewer' || isInterviewEnded) {
      return answer;
    }
    return buildInterviewerRequestText({
      answer,
      questionIndex: currentQuestionIndex,
      history: baseMessages.map((item) => ({
        role: item.role,
        content: item.content,
      })),
    });
  }, [promptMode, isInterviewEnded, currentQuestionIndex]);

  const stopActiveResponse = useCallback(async () => {
    const activeRequest = activeStreamRequestRef.current;
    if (!activeRequest) {
      return false;
    }

    activeStreamRequestRef.current = null;
    locallyCancelledRequestIdsRef.current.add(activeRequest.requestId);
    setIsGenerating(false);
    networkResilience.setWaiting(null);

    setMessages((prev) =>
      prev.map((message) =>
        message.id === activeRequest.assistantId && message.role === 'assistant'
          ? {
              ...message,
              isComplete: false,
              interruptReason: 'user_abort',
              citations: message.content.trim() ? message.citations : undefined,
            }
          : message,
      ),
    );

    await cancelStreamRequest(activeRequest.requestId);
    return true;
  }, [networkResilience]);

  const requestAssistantReply = useCallback(async (
    userContent: string,
    requestText: string,
    imageBase64?: string,
    responseTimeMs?: number,
    options: RequestAssistantReplyOptions = {},
  ) => {
    const assistantId = options.assistantId ?? generateId();
    const userMessageId = options.userMessageId ?? generateId();
    const requestId = generateRequestId();
    const assistantPrefixContent = options.existingAssistantContentPrefix ?? '';
    const retrievalQuery = options.retrievalQuery ?? userContent;
    const persistUserMessage = options.persistUserMessage ?? !options.assistantId;
    const fallbackCitations = options.fallbackCitations;
    // 在写入新消息前，先捕获用于上下文构建的历史切片。
    const currentMessages = options.baseMessages ? [...options.baseMessages] : [...messages];

    if (options.assistantId) {
      setMessages((prev) =>
        prev.map((message) =>
          message.id === assistantId
            ? {
                ...message,
                content: assistantPrefixContent,
                timestamp: Date.now(),
                isComplete: false,
                interruptReason: undefined,
                citations: fallbackCitations,
                sourceUserMessageId: options.userMessageId ?? message.sourceUserMessageId,
                requestText,
                requestImageBase64: imageBase64,
                retrievalQuery,
                requestContentPrefix: assistantPrefixContent,
              }
            : message,
        ),
      );
    } else {
      setMessages((prev) => [
        ...prev,
        {
          id: userMessageId,
          role: "user",
          content: userContent,
          timestamp: Date.now(),
          responseTimeMs,
        },
        {
          id: assistantId,
          role: "assistant",
          content: assistantPrefixContent,
          timestamp: Date.now(),
          isComplete: false,
          citations: fallbackCitations,
          sourceUserMessageId: userMessageId,
          requestText,
          requestImageBase64: imageBase64,
          retrievalQuery,
          requestContentPrefix: assistantPrefixContent,
        },
      ]);
    }

    activeStreamRequestRef.current = {
      requestId,
      assistantId,
    };
    setIsGenerating(true);
    networkResilience.setWaiting(assistantId);

    let sessionId = options.sessionId === undefined ? currentSessionId : options.sessionId;
    let isNewSession = false;

    try {
      if (persistUserMessage) {
        if (!sessionId) {
          const newSession = await invoke<{ id: string }>('create_session', {
            metadata: {
              prompt_mode: promptMode,
            },
          });
          sessionId = newSession.id;
          setCurrentSessionId(sessionId);
          isNewSession = true;
        }

        if (sessionId) {
          await saveMessage(sessionId, 'user', userContent, imageBase64);
          if (isNewSession) {
            await updateSessionTitle(sessionId, userContent.slice(0, 20));
          }
        }
      }
    } catch (dbError) {
      log.error('Failed to save user message:', dbError);
    }

    let fullAssistantContent = '';

    try {
      const config = options.prefetchedConfig ?? await loadConfig();
      let hasReceivedContent = false;
      const isLocallyCancelled = () =>
        locallyCancelledRequestIdsRef.current.has(requestId);
      const preserveAssistantContentOnFailure = () => {
        if (fullAssistantContent) {
          return;
        }
        if (assistantPrefixContent) {
          updateAssistantMessage(assistantId, assistantPrefixContent);
        }
      };

      const onChunk = (content: string, done: boolean, isComplete?: boolean, finishReason?: string) => {
        if (isLocallyCancelled() && !done) {
          return;
        }

        if (!done && content) {
          hasReceivedContent = true;
          fullAssistantContent += content;
          appendAssistantChunk(assistantId, content);
        }

        if (done) {
          const rawAssistantContent = assistantPrefixContent + fullAssistantContent;
          // 截图视觉识别需要保留代码块等原始格式，其他对话统一做 Markdown 兜底清理
          const finalAssistantContent = imageBase64
            ? rawAssistantContent
            : normalizePlainText(rawAssistantContent);

          // 如果做了兜底清理，替换掉流式过程中追加的原始内容
          if (!imageBase64 && rawAssistantContent !== finalAssistantContent) {
            updateAssistantMessage(assistantId, finalAssistantContent);
          }

          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantId
                ? {
                    ...msg,
                    isComplete: isComplete ?? true,
                    interruptReason: isComplete ? undefined : getInterruptReason(finishReason),
                  }
                : msg,
            ),
          );

          if (isComplete) {
            setLastCompletedMessageId(assistantId);
          }

          if (sessionId && fullAssistantContent) {
            saveMessage(sessionId, 'assistant', finalAssistantContent).catch((err) => {
              log.error('Failed to save assistant message:', err);
            });
          }

          void triggerAssistantMemoryExtraction({
            promptMode,
            isComplete: isComplete ?? true,
            sessionId,
            userContent,
            assistantContent: finalAssistantContent,
            imageBase64,
            config,
          });

          if (isComplete && codeEditor.codeModeAutoDetect && finalAssistantContent) {
            const detection = codeDetector.detect(finalAssistantContent);
            if (detection.suggestion === 'code_mode' && detection.codeBlocks.length > 0) {
              codeEditor.setShowEditor(true);
              const firstBlock = detection.codeBlocks[0];
              codeEditor.insertCode(firstBlock.content, firstBlock.language, 'replace');
            }
          }
        }
      };

      const recentMessages = currentMessages.filter(m => m.timestamp >= sessionResumeTimestamp);
      const contextHistory = buildContextHistory(
        recentMessages,
        config.contextWindowSize ?? 5,
      );
      const retrievalPayload = !imageBase64
        ? await resolveChatRetrievalContext(
            config,
            promptMode,
            retrievalQuery,
            sessionId ?? undefined,
            {
              retrieveWithCitations: ragService.retrieveWithCitations,
              getKnowledgeReadyState,
            },
          )
        : undefined;
      updateAssistantCitations(assistantId, retrievalPayload?.citations ?? fallbackCitations);

      const send = async () => {
        if (imageBase64) {
          return sendToQwenStreamWithImage(requestText, imageBase64, config, onChunk, requestId);
        }
        return sendStream(requestText, config, onChunk, requestId, contextHistory, {
          retrievalContext: retrievalPayload?.promptContext,
        }, degradedModels);
      };

      // 用于在 catch 路径获取 sendStream 返回的路由信息
      let streamResult: Awaited<ReturnType<typeof send>> = undefined;

      try {
        streamResult = await send();
        // 智能路由：流失败时标记当前模型为降级，后续请求自动切换到备选模型
        if (streamResult && !streamResult.isComplete && streamResult.finishReason !== 'user_abort') {
          if (config?.smartRouting?.enabled && streamResult.usedProvider && streamResult.usedModel) {
            const entryId = `${streamResult.usedProvider}:${streamResult.usedModel}`;
            setDegradedModels((prev) => new Set([...prev, entryId]));
          }
        }
      } catch (error) {
        if (isLocallyCancelled()) {
          return;
        }

        // 智能路由：sendStream 异常抛出时也标记降级，防止下次请求再次选中故障模型
        if (config?.smartRouting?.enabled && streamResult?.usedProvider && streamResult?.usedModel) {
          const entryId = `${streamResult.usedProvider}:${streamResult.usedModel}`;
          setDegradedModels((prev) => new Set([...prev, entryId]));
        }

        const friendlyError = errorClassifier.classify(
          error instanceof Error ? error.message : String(error)
        );
        networkResilience.setError(assistantId, friendlyError);

        if (imageBase64 && !hasReceivedContent) {
          updateAssistantMessage(assistantId, assistantPrefixContent);
          fullAssistantContent = '';
          hasReceivedContent = false;
          try {
            await send();
            if (isLocallyCancelled()) {
              return;
            }
            networkResilience.clearError(assistantId);
            return;
          } catch (retryError) {
            if (isLocallyCancelled()) {
              return;
            }
            const retryFriendlyError = errorClassifier.classify(
              retryError instanceof Error ? retryError.message : String(retryError)
            );
            networkResilience.setError(assistantId, retryFriendlyError);
            if (assistantPrefixContent || fullAssistantContent) {
              preserveAssistantContentOnFailure();
            } else {
              updateAssistantMessage(
                assistantId,
                "❌ 图片识别失败: " + (retryError instanceof Error ? retryError.message : String(retryError)),
              );
            }
            updateAssistantCitations(assistantId, fallbackCitations);
            return;
          }
        }

        if (assistantPrefixContent || fullAssistantContent) {
          preserveAssistantContentOnFailure();
        } else {
          updateAssistantMessage(
            assistantId,
            (imageBase64 ? "❌ 图片识别失败: " : "❌ AI 回答失败: ") +
              friendlyError.message,
          );
        }
        updateAssistantCitations(assistantId, fallbackCitations);
      }
    } catch (error) {
      if (locallyCancelledRequestIdsRef.current.has(requestId)) {
        return;
      }

      const friendlyError = errorClassifier.classify(
        error instanceof Error ? error.message : String(error)
      );
      networkResilience.setError(assistantId, friendlyError);
      if (assistantPrefixContent || fullAssistantContent) {
        if (!fullAssistantContent) {
          updateAssistantMessage(assistantId, assistantPrefixContent);
        }
      } else {
        updateAssistantMessage(
          assistantId,
          (imageBase64 ? "❌ 图片识别失败: " : "❌ AI 回答失败: ") +
            friendlyError.message,
        );
      }
      updateAssistantCitations(assistantId, fallbackCitations);
    } finally {
      locallyCancelledRequestIdsRef.current.delete(requestId);
      if (activeStreamRequestRef.current?.requestId === requestId) {
        activeStreamRequestRef.current = null;
        setIsGenerating(false);
        networkResilience.setWaiting(null);
      }
    }
  }, [
    appendAssistantChunk,
    updateAssistantCitations,
    updateAssistantMessage,
    currentSessionId,
    degradedModels,
    networkResilience,
    codeEditor,
    messages,
    promptMode,
    sessionResumeTimestamp,
  ]);

  // 判断是否在底部附近
  const isNearBottom = useCallback((element: HTMLDivElement) => {
    const threshold = 100;
    return element.scrollHeight - element.scrollTop - element.clientHeight < threshold;
  }, []);

  // 处理滚动事件：滚动到底部时恢复自动滚动
  const handleScroll = useCallback(() => {
    if (!scrollRef.current) return;
    
    // 冷却时间内不恢复自动滚动
    if (Date.now() < scrollCooldownRef.current) return;
    
    const nearBottom = isNearBottom(scrollRef.current);
    if (nearBottom && !autoScrollEnabledRef.current) {
      updateAutoScroll(true);
    }
  }, [isNearBottom, updateAutoScroll]);

  // 会话切换时清空降级模型列表，确保新会话重新探测所有模型
  useEffect(() => {
    setDegradedModels(new Set());
  }, [currentSessionId]);

  // 自动滚动到底部（使用 ref 检查，避免竞态）
  useEffect(() => {
    if (messages.length && scrollRef.current && autoScrollEnabledRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, compactMode, currentView]);

  // 录音状态轮询
  useEffect(() => {
    if (isRecording) {
      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 0.1);
      }, 100);
    } else {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      setRecordingDuration(0);
    }
    
    return () => {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
      }
    };
  }, [isRecording]);

  // 实时计时器：面试官模式下显示思考用时
  useEffect(() => {
    if (!currentQuestionAskedAt || !isInterviewStarted || isInterviewEnded) {
      return;
    }
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - currentQuestionAskedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [currentQuestionAskedAt, isInterviewStarted, isInterviewEnded]);

  // 面试模式：AI 消息完成时的处理（独立 useEffect 避免闭包过期）
  useEffect(() => {
    if (!lastCompletedMessageId) return;
    
    if (promptMode === 'interviewer' && !isInterviewEnded) {
      if (!isInterviewStarted) {
        // 首次 AI 回复：标记面试开始
        setIsInterviewStarted(true);
      }
      // 无论是首次还是后续，都开始计时（因为 AI 完成了一个提问）
      setCurrentQuestionAskedAt(Date.now());
      setElapsedSeconds(0);
    }
    
    // 重置标记，避免重复触发
    setLastCompletedMessageId(null);
  }, [lastCompletedMessageId, promptMode, isInterviewStarted, isInterviewEnded]);

  // 启动时执行统一编排
  useEffect(() => {
    // Vite 预览可以编辑本地配置，窗口、快捷键和数据库只在桌面运行时初始化。
    if (!desktop) {
      void loadConfig().then(config => { if (!modeSelected.current) setPromptMode(getPromptMode(config)); });
      return;
    }
    // 定义快捷键处理器
    const shortcutHandlers = {
      toggleRecording: () => toggleRecordingRef.current(),
      sendMessage: () => handleSendRef.current(),
      takeScreenshot: () => handleScreenshotRef.current(),
      togglePassthrough: async () => {
        const newState = await togglePassthrough();
        setPassthroughActive(newState);
      },
      toggleCompactMode: handleToggleCompactMode,
      panicHide: async () => {
        try {
          const win = getCurrentWindow();
          // 使用 document.hidden 没有直接 API，维护本地状态
          const hidden = (window as any).__aiCueHidden;
          if (hidden) {
            await win.show();
            await win.setFocus();
            (window as any).__aiCueHidden = false;
          } else {
            await win.hide();
            (window as any).__aiCueHidden = true;
          }
        } catch (e) {
          log.warn('紧急隐藏失败:', e);
        }
      },
    };

    const startupView = viewRevision.current;
    let mounted = true;
    // 在启动恢复期间用户可能已主动新建或选择会话，迟到的历史记录不可覆盖它。
    async function runBootstrap() {
      try {
        const { snapshot, lastSession } = await bootstrap(shortcutHandlers);
        if (!mounted) return;
        // 切页面会放弃待恢复的会话，但配置仍要生效，除非用户已经显式选择了模式。
        if (!modeSelected.current) setPromptMode(snapshot.promptMode);
        setCompactModeState(isCompactMode());

        // 如果有最近会话，恢复消息
        if (lastSession && startupView === viewRevision.current) {
          const msgs = await getSessionMessages(lastSession.id);
          if (!mounted || startupView !== viewRevision.current) return;
          setMessages(msgs.map(m => ({
            id: generateId(),
            role: m.role as 'user' | 'assistant',
            content: m.content,
            timestamp: m.created_at || Date.now(),
          })));
          setCurrentSessionId(lastSession.id);
          setSessionResumeTimestamp(Date.now());
          setIsInterviewStarted(false);
          setIsInterviewEnded(false);
        }
      } catch (error) {
        log.error('启动编排失败:', error);
      }
    }

    runBootstrap();

    // 组件卸载时清理资源
    return () => {
      mounted = false;
      cleanupHoverRestore();
      cleanupPassthrough();
    };
  }, [desktop]);

  // 注册窗口移动/缩放事件，保存窗口位置
  useEffect(() => {
    if (!desktop) return;
    const mainWindow = getCurrentWindow();

    const unlistenMove = mainWindow.onMoved(() => {
      saveWindowBounds(); // 根据 compactMode 状态自动传入正确的 mode
    });
    
    const unlistenResize = mainWindow.onResized(() => {
      saveWindowBounds();
    });
    
    return () => {
      unlistenMove.then(fn => fn());
      unlistenResize.then(fn => fn());
    };
  }, [desktop]);

  // 发送消息并调用 AI 生成回答
  const handleSend = async () => {
    if (!input.trim() || !desktop || isRecording || (promptMode === 'interviewer' && isInterviewEnded)) return;

    if (isGenerating) {
      await stopActiveResponse();
    }

    const question = input.trim();
    setInput("");
    
    // 面试官模式：用户发送消息时停止计时并记录
    let responseTimeMs: number | undefined = undefined;
    if (promptMode === 'interviewer' && isInterviewStarted && !isInterviewEnded && currentQuestionAskedAt) {
      const now = Date.now();
      const durationMs = now - currentQuestionAskedAt;
      responseTimeMs = durationMs;
      const lastAIMessage = messages.filter(m => m.role === 'assistant').pop();
      setQuestionTimings(prev => [...prev, {
        questionIndex: currentQuestionIndex,
        questionContent: lastAIMessage?.content?.substring(0, 100) || '',
        askedAt: currentQuestionAskedAt,
        answeredAt: now,
        durationMs,
      }]);
      setCurrentQuestionIndex(prev => prev + 1);
      setCurrentQuestionAskedAt(null);
    }
    
    const imageBase64 = latestScreenshotContext?.imageBase64;
    const requestText = imageBase64
      ? buildScreenshotFollowUpPrompt(question)
      : buildRequestTextByMode(question, messages);

    await requestAssistantReply(question, requestText, imageBase64, responseTimeMs);
  };

  // 获取最新 AI 回答（用于紧凑模式显示）
  const latestAIMessage = useMemo(() => {
    if (!messages || messages.length === 0) return null;
    // 从后往前找最新的 AI 消息
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') {
        return messages[i].content;
      }
    }
    return null;
  }, [messages]);

  // 打开导出对话框
  const handleOpenExport = () => {
    if (currentSessionId && messages.length > 0) {
      setExportDialogOpen(true);
    }
  };

  // 关闭导出对话框
  const handleCloseExport = () => {
    setExportDialogOpen(false);
  };

  // 处理复盘
  const handleReview = (sessionId: string, sessionTitle: string) => {
    setReviewSessionId(sessionId);
    setReviewSessionTitle(sessionTitle);
    setReviewDialogOpen(true);
  };

  // 结束面试
  const handleEndInterview = async () => {
    if (promptMode !== 'interviewer') return;
    if (!currentSessionId || isGenerating) return;
    
    try {
      const completedAt = await endInterview(currentSessionId);
      
      // 更新本地 sessions 列表中的 completed_at
      setSessions(prev => prev.map(s => 
        s.id === currentSessionId ? { ...s, completed_at: completedAt } : s
      ));
      
      // 设置面试结束状态
      setIsInterviewEnded(true);
      
      // 自动弹出复盘对话框
      const currentSession = sessions.find(s => s.id === currentSessionId);
      handleReview(currentSessionId, currentSession?.title || '当前会话');
    } catch (error) {
      log.error('结束面试失败:', error);
    }
  };

  // 面试官模式：手动推进到下一题（用于卡题兜底）
  const handleForceNextQuestion = async () => {
    if (promptMode !== 'interviewer' || !isInterviewStarted || isInterviewEnded || isGenerating) {
      return;
    }

    let responseTimeMs: number | undefined = undefined;
    if (currentQuestionAskedAt) {
      const now = Date.now();
      const durationMs = now - currentQuestionAskedAt;
      responseTimeMs = durationMs;
      const lastAIMessage = messages.filter(m => m.role === 'assistant').pop();
      setQuestionTimings(prev => [...prev, {
        questionIndex: currentQuestionIndex,
        questionContent: lastAIMessage?.content?.substring(0, 100) || '',
        askedAt: currentQuestionAskedAt,
        answeredAt: now,
        durationMs,
      }]);
      setCurrentQuestionIndex(prev => prev + 1);
      setCurrentQuestionAskedAt(null);
    }

    const fallbackAnswer = '这题我先回答到这里，请直接进入下一题。';
    const requestText = buildRequestTextByMode(fallbackAnswer, messages);
    await requestAssistantReply(fallbackAnswer, requestText, undefined, responseTimeMs);
  };

  // 面试设置提交处理
  const handleInterviewSetupSubmit = async (jd: string, resume: string, company: string, position: string) => {
    const revision = ++viewRevision.current;
    setInterviewJd(jd);
    setInterviewResume(resume);
    setInterviewCompany(company);
    setInterviewPosition(position);
    setSetupBackground(null);

    // 更新 config 的 interviewBackground，三种模式共用此背景信息
    const config = await loadConfig();
    await saveConfig({
      ...config,
      interviewBackground: {
        ...config.interviewBackground,
        enabled: true,
        jd,
        resume,
        company,
        position,
      }
    });

    // 面试官模式：启动模拟面试（清空会话 + 自动发开场白）
    // 其他模式：仅保存背景信息，不影响当前会话，后续回复自动注入
    if (promptMode !== 'interviewer' || !desktop || revision !== viewRevision.current) return;

    setIsInterviewStarted(true);
    setQuestionTimings([]);
    setCurrentQuestionIndex(0);
    setCurrentQuestionAskedAt(null);
    setElapsedSeconds(0);

    // 先清空历史消息，确保新面试不受旧消息影响
    setMessages([]);
    setCurrentSessionId(null);
    setSessionResumeTimestamp(Date.now());

    // 自动发送面试开始消息，触发 AI 面试官的开场白
    const triggerMessage = "你好面试官，我已准备好，请开始面试。";
    await requestAssistantReply(triggerMessage, triggerMessage, undefined, undefined, { sessionId: null, baseMessages: [] });
  };

  // 关闭复盘对话框
  const handleCloseReview = () => {
    setReviewDialogOpen(false);
    setReviewSessionId(null);
    setReviewSessionTitle('');
  };

  const navigate = async (view: WorkspaceView) => {
    if (view === currentView) return;
    if (compactMode) {
      await setCompactMode(false);
      setCompactModeState(false);
    }
    changeView(view);
    if (!desktop) return;
    if (view === 'knowledge') {
      clearRagError();
      await refreshKnowledgeBases().catch(error => log.error('加载知识库失败:', error));
    }
    if (view === 'sessions') {
      await handleSearchSessions('');
    }
  };

  // 选择会话
  const handleSelectSession = async (session: Session) => {
    const revision = ++viewRevision.current;
    try {
      const msgs = await getSessionMessages(session.id);
      if (revision !== viewRevision.current) return;
      if (session.id !== currentSessionId) {
        setInput('');
        setLatestScreenshotContext(null);
      }
      setMessages(msgs.map(m => ({
        id: generateId(),
        role: m.role as 'user' | 'assistant',
        content: m.content,
        timestamp: m.created_at || Date.now(),
      })));
      setCurrentSessionId(session.id);
      // 同步 promptMode 到该会话的模式
      selectPromptMode((session.prompt_mode as PromptMode) || 'assistant');
      // 记录切换时间戳（用于上下文隔离）
      setSessionResumeTimestamp(Date.now());
      // 默认为“面试未开始”状态
      setIsInterviewStarted(false);
      setIsInterviewEnded(false);
      // 清理计时状态
      setQuestionTimings([]);
      setCurrentQuestionAskedAt(null);
      setCurrentQuestionIndex(0);
      setElapsedSeconds(0);
      setInterviewJd('');
      setInterviewResume('');
      returnToWorkspace();
    } catch (error) {
      log.error('Failed to load session messages:', error);
    }
  };

  // 删除会话
  const handleDeleteSession = async (sessionId: string) => {
    try {
      await deleteSession(sessionId);
      // 刷新列表（按当前模式筛选）
      const sessionList = await listSessions(promptMode);
      setSessions(sessionList);
      // 如果删的是当前活跃会话，重置
      if (sessionId === currentSessionId) {
        setMessages([]);
        setCurrentSessionId(null);
      }
    } catch (error) {
      log.error('Failed to delete session:', error);
    }
  };

  // 搜索会话（按当前模式筛选）
  const handleSearchSessions = async (keyword: string) => {
    const revision = ++historyQueryRevision.current;
    try {
      const matches = keyword.trim() ? await searchSessions(keyword, promptMode) : await listSessions(promptMode);
      if (revision === historyQueryRevision.current) setSessions(matches);
    } catch (error) {
      log.error('Failed to search sessions:', error);
    }
  };

  const handleNewSession = () => {
    if (isRecording || isGenerating) return;
    setInput('');
    messageSearch.closeSearch();
    updateAutoScroll(true);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setMessages([]);
    setCurrentSessionId(null);
    setLatestScreenshotContext(null);
    setIsInterviewStarted(false);
    setIsInterviewEnded(false);
    // 记录新建时间戳（用于上下文隔离）
    setSessionResumeTimestamp(Date.now());
    // 清理计时状态
    setQuestionTimings([]);
    setCurrentQuestionAskedAt(null);
    setCurrentQuestionIndex(0);
    setElapsedSeconds(0);
    setInterviewJd('');
    setInterviewResume('');
    returnToWorkspace();
  };

  // 开始/停止录音
  const toggleRecording = async () => {
    if (isRecording) {
      // 停止录音
      try {
        const wavData: number[] = await invoke("stop_audio_recording");
        setIsRecording(false);
        
        // 将 number[] 转换为 Uint8Array
        const audioData = new Uint8Array(wavData);
        
        // 添加系统消息
        setMessages(prev => [...prev, {
          id: generateId(),
          role: "assistant",
          content: `🎤 录音完成！音频大小: ${(audioData.length / 1024).toFixed(1)}KB\n\n正在识别语音...`,
          timestamp: Date.now(),
        }]);

        try {
          const config = await loadConfig();
          const recognizingMsgId = messages[messages.length - 1]?.id || generateId();

          const result = await recognizeSpeech(audioData, config, {
            onRetry: (state) => {
              if (state.isRetrying) {
                setMessages(prev => prev.map(m =>
                  m.id === recognizingMsgId
                    ? {
                        ...m,
                        content: `🎤 识别失败，正在重试 (${state.attempt}/3)...\n${state.lastError || ''}`,
                      }
                    : m
                ));
              }
            },
          });
          const text = result.text;

          if (text.trim()) {
            setMessages((prev) => prev.slice(0, -1));
            const imageBase64 = latestScreenshotContext?.imageBase64;
            const requestText = imageBase64
              ? buildScreenshotFollowUpPrompt(text)
              : buildRequestTextByMode(text, messages);

            // 面试官模式：语音输入时停止计时并记录
            let responseTimeMs: number | undefined = undefined;
            if (promptMode === 'interviewer' && isInterviewStarted && !isInterviewEnded && currentQuestionAskedAt) {
              const now = Date.now();
              const durationMs = now - currentQuestionAskedAt;
              responseTimeMs = durationMs;
              const lastAIMessage = messages.filter(m => m.role === 'assistant').pop();
              setQuestionTimings(prev => [...prev, {
                questionIndex: currentQuestionIndex,
                questionContent: lastAIMessage?.content?.substring(0, 100) || '',
                askedAt: currentQuestionAskedAt,
                answeredAt: now,
                durationMs,
              }]);
              setCurrentQuestionIndex(prev => prev + 1);
              setCurrentQuestionAskedAt(null);
            }

            await requestAssistantReply(text, requestText, imageBase64, responseTimeMs, {
              prefetchedConfig: config,
            });
          } else {
            setMessages(prev => prev.slice(0, -1).concat([{
              id: generateId(),
              role: "assistant",
              content: "未识别到有效语音，请重试",
              timestamp: Date.now(),
            }]));
          }
        } catch (err) {
          setMessages(prev => prev.slice(0, -1).concat([{
            id: generateId(),
            role: "assistant",
            content: getSpeechErrorMessage(err),
            timestamp: Date.now(),
          }]));
        }
        
      } catch (err) {
        log.error("停止录音失败:", err);
        setMessages(prev => [...prev, {
          id: generateId(),
          role: "assistant",
          content: "❌ 录音失败: " + String(err),
          timestamp: Date.now(),
        }]);
        setIsRecording(false);
      }
    } else {
      // 开始录音
      try {
        // 面试官模式使用麦克风，其他模式使用系统音频
        const audioSource = promptMode === 'interviewer' ? 'microphone' : 'system';
        // 使用带事件发射的录音命令，用于波形可视化
        await invoke("start_audio_recording_with_events", { audioSource });
        setIsRecording(true);

        const listeningText = promptMode === 'interviewer' 
          ? "🎤 正在聆听麦克风...\n再次点击 🎤 停止录音"
          : "🎤 正在聆听电脑音频...\n再次点击 🎤 停止录音";
        setMessages(prev => [...prev, {
          id: generateId(),
          role: "assistant",
          content: listeningText,
          timestamp: Date.now(),
        }]);
        
      } catch (err) {
        log.error("开始录音失败:", err);
        setMessages(prev => [...prev, {
          id: generateId(),
          role: "assistant",
          content: "❌ 无法开始录音: " + String(err),
          timestamp: Date.now(),
        }]);
      }
    }
  };

  // 截图功能
  const handleScreenshot = async () => {
    if (isRecording || isGenerating) return;
    
    // 记录截图开始
    perfScreenshotStart();
    
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const mainWindow = getCurrentWindow();
    const existingScreenshotWindow = await WebviewWindow.getByLabel("screenshot");
    let activeSourcePath: string | null = null;
    let cleanupListeners = () => {};

    // 截图前临时关闭穿透模式（穿透模式下无法接收截图窗口的鼠标事件）
    const wasPassthroughEnabled = isPassthroughEnabled();
    if (wasPassthroughEnabled) {
      await setPassthrough(false);
    }

    const restoreMainWindow = async () => {
      await mainWindow.show();
      await mainWindow.setFocus();
      // 截图结束后恢复穿透模式
      if (wasPassthroughEnabled) {
        await setPassthrough(true);
      }
    };
    
    try {
      if (existingScreenshotWindow) {
        await existingScreenshotWindow.close();
      }

      await mainWindow.hide();
      await new Promise((resolve) => setTimeout(resolve, 150));

      const capture = await invoke<ScreenCaptureResult>('capture_full_screen');
      activeSourcePath = capture.source_path;
      
      // 记录截图捕获完成
      perfScreenshotCaptureDone({
        logicalWidth: capture.logical_width,
        logicalHeight: capture.logical_height,
        physicalWidth: capture.physical_width,
        physicalHeight: capture.physical_height,
      });
      
      const cleanupCallbacks: Array<() => void> = [];
      cleanupListeners = () => {
        cleanupCallbacks.forEach((callback) => callback());
        cleanupCallbacks.length = 0;
      };

      const unlistenComplete = await listen<ScreenshotCompletePayload>('screenshot-complete', (event) => {
        cleanupListeners();
        void (async () => {
          try {
            await restoreMainWindow();

            const bytes = new Uint8Array(event.payload.imageData);
            const imageBase64 = bytesToBase64(bytes);
            setLatestScreenshotContext({
              imageBase64,
              debugPath: event.payload.debugPath,
              createdAt: Date.now(),
            });
            // 记录截图完成
            perfScreenshotComplete();
            await requestAssistantReply("📷 [已发送截图]", SCREENSHOT_ANALYSIS_PROMPT, imageBase64);
          } catch (error) {
            await restoreMainWindow();
            setMessages((prev) => [
              ...prev,
              {
                id: generateId(),
                role: "assistant",
                content: "❌ 截图识别失败: " + (error instanceof Error ? error.message : String(error)),
                timestamp: Date.now(),
              },
            ]);
          }
        })();
      });
      cleanupCallbacks.push(unlistenComplete);

      const unlistenCancel = await listen('screenshot-cancelled', () => {
        cleanupListeners();
        // 记录截图取消
        perfScreenshotCancelled();
        void restoreMainWindow();
      });
      cleanupCallbacks.push(unlistenCancel);

      const screenshotUrl = `/screenshot.html?` +
        `transportType=disk` +
        `&payloadRef=${encodeURIComponent(capture.source_path)}` +
        `&logicalWidth=${capture.logical_width}` +
        `&logicalHeight=${capture.logical_height}` +
        `&physicalWidth=${capture.physical_width}` +
        `&physicalHeight=${capture.physical_height}`;

      new WebviewWindow('screenshot', {
        url: screenshotUrl,
        x: capture.screen_x,
        y: capture.screen_y,
        width: capture.logical_width,
        height: capture.logical_height,
        decorations: false,
        transparent: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        focus: true,
        resizable: false,
      });
      
      // 记录截图窗口创建
      perfScreenshotWindowCreated();
    } catch (err) {
      cleanupListeners();
      // 记录截图错误
      perfScreenshotError(err instanceof Error ? err.message : String(err));
      if (activeSourcePath) {
        try {
          await invoke("cancel_screenshot", { sourcePath: activeSourcePath });
        } catch {
          // Ignore cleanup failure.
        }
      }
      try {
        await restoreMainWindow();
      } catch {
        // Ignore restore failure.
      }

      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: "assistant",
          content: "❌ 截图失败: " + (err instanceof Error ? err.message : String(err)),
          timestamp: Date.now(),
        },
      ]);
    }
  };

  // 更新快捷键回调的函数引用
  useEffect(() => {
    toggleRecordingRef.current = toggleRecording;
    handleSendRef.current = handleSend;
    handleScreenshotRef.current = handleScreenshot;
  });

  // 继续生成功能
  const handleContinueGeneration = useCallback(async (messageId: string) => {
    const continuePlan = buildContinueGenerationPlan(messages, messageId);
    if (!continuePlan) return;

    await requestAssistantReply(
      continuePlan.userContent,
      continuePlan.requestText,
      continuePlan.requestImageBase64,
      undefined,
      {
        assistantId: messageId,
        userMessageId: continuePlan.userMessageId,
        baseMessages: continuePlan.baseMessages,
        persistUserMessage: false,
        sessionId: currentSessionId,
        retrievalQuery: continuePlan.retrievalQuery,
        fallbackCitations: continuePlan.fallbackCitations,
        existingAssistantContentPrefix: continuePlan.existingAssistantContentPrefix,
      },
    );
  }, [messages, currentSessionId, requestAssistantReply]);

  // 重试消息功能
  const handleRetryMessage = useCallback(async (messageId: string) => {
    const messageIndex = messages.findIndex(m => m.id === messageId);
    if (messageIndex <= 0) return;
    const targetMessage = messages[messageIndex];
    if (!targetMessage || targetMessage.role !== 'assistant') return;
    const sourceUser = findSourceUserMessage(messages, messageIndex, targetMessage.sourceUserMessageId);
    if (!sourceUser) return;

    const fallbackRequestText = targetMessage.requestImageBase64
      ? SCREENSHOT_ANALYSIS_PROMPT
      : buildRequestTextByMode(sourceUser.message.content, messages.slice(0, sourceUser.index));
    const retryPlan = buildRetryMessagePlan(
      messages,
      messageId,
      fallbackRequestText,
      latestScreenshotContext?.imageBase64,
    );
    if (!retryPlan) return;

    networkResilience.clearError(messageId);
    await requestAssistantReply(
      retryPlan.userContent,
      retryPlan.requestText,
      retryPlan.requestImageBase64,
      undefined,
      {
        assistantId: messageId,
        userMessageId: retryPlan.userMessageId,
        baseMessages: retryPlan.baseMessages,
        persistUserMessage: false,
        sessionId: currentSessionId,
        retrievalQuery: retryPlan.retrievalQuery,
        fallbackCitations: retryPlan.fallbackCitations,
        existingAssistantContentPrefix: retryPlan.existingAssistantContentPrefix,
      },
    );
  }, [
    messages,
    networkResilience,
    requestAssistantReply,
    buildRequestTextByMode,
    latestScreenshotContext,
    currentSessionId,
  ]);

  // 搜索功能：Ctrl+F 快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (currentView !== 'main' || compactMode || setupBackground || exportDialogOpen || reviewDialogOpen) return;
      // Ctrl+F 或 Cmd+F 打开搜索
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        if (messageSearch.isSearchOpen) {
          // 已打开时聚焦输入框
          document.querySelector<HTMLInputElement>('[data-search-input]')?.focus();
        } else {
          messageSearch.openSearch();
        }
      }
      // ESC 关闭搜索
      if (e.key === 'Escape' && messageSearch.isSearchOpen) {
        messageSearch.closeSearch();
      }
    };
    
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentView, compactMode, setupBackground, exportDialogOpen, reviewDialogOpen, messageSearch]);

  // 搜索功能：关键词变化时执行搜索（防抖）
  const { isSearchOpen, keyword, executeSearch, results, currentIndex, getCurrentMessageId } = messageSearch;
  useEffect(() => {
    if (!isSearchOpen) return;
    
    const timer = setTimeout(() => {
      executeSearch(messages);
    }, 200);
    
    return () => clearTimeout(timer);
  }, [isSearchOpen, keyword, messages, executeSearch]);

  // 搜索功能：当前焦点变化时滚动
  useEffect(() => {
    if (!isSearchOpen) return;

    const messageId = getCurrentMessageId();
    if (messageId) {
      // 暂停自动滚动
      updateAutoScroll(false);
      
      // 滚动到目标消息
      const element = document.querySelector(`[data-message-id="${messageId}"]`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      
      // 设置冷却时间，避免立即恢复自动滚动
      scrollCooldownRef.current = Date.now() + 2000;
    }
  }, [currentIndex, isSearchOpen, results, getCurrentMessageId, updateAutoScroll]);

  // 最小化窗口
  const handleMinimize = async () => {
    await minimizeToRightDock();
    setCompactModeState(isCompactMode());
  };

  // 关闭窗口
  const handleClose = async () => {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const mainWindow = getCurrentWindow();
    await mainWindow.close();
  };

  // 格式化录音时长
  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 10);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms}`;
  };

  // 格式化思考用时（面试官模式）
  const formatThinkingDuration = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins > 0) {
      return `${mins}分${secs.toString().padStart(2, '0')}秒`;
    }
    return `${secs}秒`;
  };

  // 紧凑模式渲染
  if (compactMode && currentView === 'main') {
    return (
      <CompactView
        latestAIMessage={latestAIMessage}
        isStreaming={isGenerating}
        onExpand={handleToggleCompactMode}
        onClose={handleClose}
        passthroughActive={passthroughActive}
        promptMode={promptMode}
        isRecording={isRecording}
        recordingDuration={recordingDuration}
        targetPosition={_interviewPosition || undefined}
        targetCompany={_interviewCompany || undefined}
        isInterviewMode={isInterviewStarted}
        onTogglePassthrough={async () => {
          const newState = await togglePassthrough();
          setPassthroughActive(newState);
        }}
      />
    );
  }

  const busy = isRecording || isGenerating;
  const ended = promptMode === 'interviewer' && isInterviewEnded;
  const desktopData = ['sessions', 'knowledge', 'memory'].includes(currentView);
  const actions: WorkspaceAction[] = [];
  if (currentView === 'main') {
    if (promptMode !== 'interviewer') {
      actions.push({ label: '面试背景', icon: BriefcaseBusiness, run: openInterviewSetup });
    }
    actions.push(
      { label: '代码编辑器', icon: Code2, pressed: codeEditor.showEditor, run: codeEditor.toggleEditor },
      {
        label: '导出当前会话',
        icon: Download,
        disabled: !currentSessionId || !messages.length,
        run: handleOpenExport,
      },
      {
        label: '极速模式',
        icon: Zap,
        pressed: promptMode === 'cheat',
        run: async () => {
          const config = await loadConfig();
          const next = {
            ...config,
            promptTemplateId: config.promptTemplateId === 'cheat' ? 'tech' : 'cheat',
          };
          await saveConfig(next);
          selectPromptMode(getPromptMode(next));
        },
      },
    );
    if (desktop) {
      actions.push(
        { label: '紧凑模式', icon: Minimize2, run: handleToggleCompactMode },
        {
          label: '点击穿透',
          icon: MousePointer2,
          pressed: passthroughActive,
          run: async () => setPassthroughActive(await togglePassthrough()),
        },
      );
    }
  }
  actions.push(
    { label: '快捷键设置', icon: Keyboard, run: () => navigate('shortcuts'), narrowOnly: true },
    { label: '设置', icon: Settings, run: () => navigate('settings'), narrowOnly: true },
  );

  return (
    <div className="workspace" data-desktop={desktop}>
      <WorkspaceNavigation
        view={currentView}
        onNavigate={navigate}
        onNewSession={handleNewSession}
        busy={busy}
      />
      <WorkspaceHeader
        view={currentView}
        desktop={desktop}
        busy={busy}
        searchOpen={isSearchOpen}
        actions={actions}
        onNewSession={handleNewSession}
        onMinimize={handleMinimize}
        onClose={handleClose}
        onSearch={isSearchOpen ? messageSearch.closeSearch : messageSearch.openSearch}
      />
      <main className="workspace-body" data-interactive={currentView !== 'main' || undefined}>
        <div className="chat-workspace" hidden={currentView !== 'main'}>
          <MessageSearchBar />
          {promptMode === 'interviewer' && messages.length > 0 && (
            <div className="interview-controls">
              <span>{ended ? '面试已结束' : '面试官模式'}</span>
              {!isInterviewStarted && !ended && <button onClick={openInterviewSetup}>开始面试</button>}
              {isInterviewStarted && !ended && currentSessionId && (
                <>
                  <button disabled={isGenerating} onClick={handleForceNextQuestion}>
                    下一题
                  </button>
                  <button disabled={isGenerating} onClick={handleEndInterview}>
                    结束面试
                  </button>
                </>
              )}
            </div>
          )}
          <div className="relative flex flex-1 min-h-0">
            <div className="conversation-column">
              <div
                className="conversation-scroll"
                ref={scrollRef}
                onScroll={handleScroll}
                onWheel={(e) => {
                  if (e.deltaY < 0 && autoScrollEnabledRef.current) updateAutoScroll(false);
                }}
              >
                <div className="reading-column">
                  {messages.length === 0 ? (
                    <WorkspaceWelcome
                      mode={promptMode}
                      desktop={desktop}
                      onSetup={openInterviewSetup}
                      onChoose={(question) => {
                        setInput(question);
                        inputRef.current?.focus();
                      }}
                    />
                  ) : (
                    messages.map((message) => (
                      <article
                        key={message.id}
                        data-message-id={message.id}
                        data-role={message.role}
                        className="chat-message message-enter"
                      >
                        <div className="message-author">
                          {message.role === 'assistant' ? (
                            <>
                              <AudioLines size={14} />
                              AI Cue
                            </>
                          ) : (
                            <>
                              <UserRound size={13} />我
                            </>
                          )}
                        </div>
                        <div className="message-body" data-interactive="true">
                          <MessageContent
                            content={message.content}
                            variant={message.role}
                            isComplete={message.isComplete}
                            interruptReason={message.interruptReason}
                            isGenerating={isGenerating}
                            onContinue={() => handleContinueGeneration(message.id)}
                            messageId={message.id}
                            highlightEnabled={isSearchOpen}
                          />
                          {message.role === 'assistant' &&
                            message.content.trim() &&
                            !!message.citations?.length && <MessageCitations citations={message.citations} />}
                          {message.role === 'user' &&
                            message.responseTimeMs != null &&
                            promptMode === 'interviewer' && (
                              <div className="mt-1 flex items-center gap-1 text-xs text-cue-500">
                                <Clock size={12} />
                                用时 {formatThinkingDuration(Math.floor(message.responseTimeMs / 1000))}
                              </div>
                            )}
                          {networkResilience.activeErrors[message.id] && (
                            <FriendlyErrorCard
                              error={networkResilience.activeErrors[message.id]}
                              onRetry={() => handleRetryMessage(message.id)}
                              onDismiss={() => networkResilience.clearError(message.id)}
                            />
                          )}
                        </div>
                      </article>
                    ))
                  )}
                  {isGenerating && (
                    <div role="status" className="flex items-center gap-2 text-xs text-cue-500">
                      <AudioLines size={16} className="animate-pulse" />
                      {(networkResilience.waitingMessageId &&
                        getWaitingHint(networkResilience.getWaitingSeconds())) ||
                        '正在回答…'}
                    </div>
                  )}
                  {promptMode === 'interviewer' &&
                    isInterviewStarted &&
                    !ended &&
                    currentQuestionAskedAt &&
                    !isGenerating && (
                      <div className="flex items-center gap-2 text-xs text-cue-500">
                        <Clock size={14} />
                        思考用时 {formatThinkingDuration(elapsedSeconds)}
                      </div>
                    )}
                </div>
              </div>
            </div>
            {codeEditor.showEditor && (
              <Suspense fallback={<LoadingFallback />}>
                <CodeEditorPanel
                  className="workspace-editor"
                  onClose={() => codeEditor.setShowEditor(false)}
                  onInsertToInput={(code) => setInput((prev) => prev + '\n\n```\n' + code + '\n```\n')}
                />
              </Suspense>
            )}
            {!autoScrollEnabled && isGenerating && (
              <button
                className="absolute bottom-2 right-4 flex items-center gap-1 rounded-full bg-cue-700 px-3 py-1.5 text-xs text-white"
                onClick={() => {
                  updateAutoScroll(true);
                  scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
                }}
              >
                <ChevronDown size={14} />
                滚动到底部
              </button>
            )}
          </div>
          <WorkspaceComposer
            inputRef={inputRef}
            value={input}
            mode={promptMode}
            desktop={desktop}
            recording={isRecording}
            recordingTime={formatDuration(recordingDuration)}
            generating={isGenerating}
            ended={ended}
            onChange={setInput}
            onRecord={toggleRecording}
            onCapture={handleScreenshot}
            onStop={stopActiveResponse}
            onSend={handleSend}
          />
        </div>
        <Suspense fallback={<LoadingFallback />}>
          {currentView === 'settings' && (
            <SettingsPanel
              isOpen
              onOpenKnowledgeBase={() => navigate('knowledge')}
              onOpenMemoryManagement={() => navigate('memory')}
              onSaved={(config) => selectPromptMode(getPromptMode(config))}
              onClose={returnToWorkspace}
            />
          )}
          {currentView === 'shortcuts' && <ShortcutSettingsPanel isOpen onClose={returnToWorkspace} />}
          {!desktop && desktopData ? (
            <section className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-cue-500">
              <Monitor size={28} />
              <h2 className="font-semibold text-cue-900">{workspaceViews[currentView].label}</h2>
              <p className="text-sm">数据保存在本机，请在 AI Cue 桌面端查看。</p>
              <button
                className="rounded-lg bg-cue-100 px-3 py-2 text-sm text-cue-700"
                onClick={returnToWorkspace}
              >
                返回工作台
              </button>
            </section>
          ) : (
            <>
              {currentView === 'sessions' && (
                <SessionList
                  sessions={sessions}
                  currentSessionId={currentSessionId}
                  onSelectSession={handleSelectSession}
                  onNewSession={handleNewSession}
                  busy={busy}
                  onDeleteSession={handleDeleteSession}
                  onSearch={handleSearchSessions}
                  onBack={returnToWorkspace}
                  onReview={handleReview}
                />
              )}
              {currentView === 'knowledge' && <KnowledgeBasePanel onBack={returnToWorkspace} />}
              {currentView === 'memory' && <MemoryManagementPanel onBack={returnToWorkspace} />}
            </>
          )}
        </Suspense>
      </main>

      <Suspense
        fallback={
          <div className="fixed inset-0 z-50 bg-white/90">
            <LoadingFallback />
          </div>
        }
      >
        {/* 导出对话框 */}
        {exportDialogOpen && currentSessionId && (
          <ExportDialog
            isOpen={exportDialogOpen}
            onClose={handleCloseExport}
            session={{
              id: currentSessionId,
              title: sessions.find((s) => s.id === currentSessionId)?.title || '当前会话',
              created_at: Date.now(),
              updated_at: Date.now(),
            }}
            messageCount={messages.length}
          />
        )}

        {/* 复盘对话框 */}
        {promptMode === 'interviewer' && reviewDialogOpen && reviewSessionId && (
          <ReviewDialog
            isOpen={reviewDialogOpen}
            onClose={handleCloseReview}
            sessionId={reviewSessionId}
            sessionTitle={reviewSessionTitle}
            questionTimings={questionTimings}
          />
        )}
      </Suspense>

      {/* 面试设置对话框 */}
      {setupBackground && (
        <InterviewSetupDialog
          background={setupBackground}
          onClose={() => setSetupBackground(null)}
          onSubmit={handleInterviewSetupSubmit}
          submitLabel={desktop && promptMode === 'interviewer' ? '开始面试' : '保存'}
        />
      )}
    </div>
  );
}

export default App;
