import { useState, useCallback, useEffect, useRef } from 'react';
import { X, Briefcase, FileText, Building2, Target, Upload, Loader2 } from 'lucide-react';
import type { InterviewBackground } from '../store/config';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { ragService } from '../services/ragService';
import { createLogger } from '../services/logger';

const log = createLogger('InterviewSetupDialog');

interface InterviewSetupDialogProps {
  background: InterviewBackground;
  onClose: () => void;
  // 新增 company 和 position 参数，用于个性化 prompt 注入
  onSubmit: (jd: string, resume: string, company: string, position: string) => void;
  // 提交按钮文字：面试官模式默认「开始面试」，其他模式建议传「保存」
  submitLabel?: string;
}

export function InterviewSetupDialog({ background, onClose, onSubmit, submitLabel = '开始面试' }: InterviewSetupDialogProps) {
  const [jd, setJd] = useState(background.jd);
  const [resume, setResume] = useState(background.resume);
  const [company, setCompany] = useState(background.company);
  const [position, setPosition] = useState(background.position);
  const [positionError, setPositionError] = useState('');
  const positionRef = useRef<HTMLInputElement>(null);
  // 简历文件导入状态
  const [isImportingResume, setIsImportingResume] = useState(false);
  const [resumeImportError, setResumeImportError] = useState('');

  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // 原生模态框负责 Tab 焦点边界，并在关闭时把焦点还给原入口。
    const dialog = dialogRef.current;
    dialog?.showModal();
    positionRef.current?.focus();
    return () => dialog?.close();
  }, []);

  // 验证并提交，岗位必填，JD 改为可选
  const handleSubmit = useCallback(() => {
    const trimmedPosition = position.trim();
    if (!trimmedPosition) {
      setPositionError('请输入目标岗位');
      positionRef.current?.focus();
      return;
    }
    setPositionError('');
    onSubmit(jd.trim(), resume.trim(), company.trim(), trimmedPosition);
  }, [jd, resume, company, position, onSubmit]);

  // 导入简历文件（PDF / Markdown），复用 RAG 文档解析能力，导入后覆盖
  const handleImportResume = useCallback(async () => {
    setResumeImportError('');
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: '简历文件', extensions: ['pdf', 'md', 'markdown'] }],
      });
      if (!selected || typeof selected !== 'string') return;

      setIsImportingResume(true);
      // enableOcr 兜底扫描版 PDF；文字版 PDF 不会触发 OCR，无副作用
      const parsed = await ragService.parseDocument(selected, { enableOcr: true });
      const text = parsed.blocks.map((b) => b.text).filter(Boolean).join('\n').trim();
      if (!text) {
        setResumeImportError('未从文件中提取到文字，请改用文字版简历或直接粘贴');
        return;
      }
      setResume(text);
      log.info(`简历导入成功: ${parsed.metadata.fileName}, ${text.length} 字符`);
    } catch (err) {
      log.error('简历导入失败', err);
      setResumeImportError(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsImportingResume(false);
    }
  }, []);

  // 键盘事件处理
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSubmit();
    }
  }, [handleSubmit]);

  return (
    <dialog ref={dialogRef} aria-labelledby="interview-setup-title"
      className="m-auto w-[min(560px,calc(100%-24px))] max-h-[92vh] rounded-xl border border-cue-200 bg-white p-0 text-cue-900 shadow-xl backdrop:bg-slate-950/40"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={handleKeyDown}
    >
      <div className="flex max-h-[90vh] flex-col">
        {/* 标题栏 */}
        <div className="flex items-center justify-between p-4 border-b border-cue-200 flex-shrink-0">
          <div className="flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-cue-600" />
            <h2 id="interview-setup-title" className="text-base font-semibold text-cue-900">面试背景</h2>
          </div>
          <button
            onClick={onClose} aria-label="关闭面试背景"
            className="p-1 hover:bg-cue-100 rounded transition-colors"
          >
            <X className="w-4 h-4 text-cue-600" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* 目标公司 + 岗位 并排 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="setup-company" className="flex items-center gap-1.5 text-xs font-medium text-cue-800 mb-2">
                <Building2 className="w-3.5 h-3.5" />
                目标公司
                <span className="text-cue-400 text-[10px] ml-1">（可选）</span>
              </label>
              <input
                type="text"
                id="setup-company" value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="如：字节跳动、阿里、腾讯"
                className="w-full px-3 py-2 text-sm bg-cue-100/50 border border-cue-200 rounded-lg placeholder:text-cue-400 text-cue-900 focus:outline-none focus:ring-2 focus:ring-cue-300 focus:border-cue-300 transition-colors"
              />
            </div>
            <div>
              <label htmlFor="setup-position" className="flex items-center gap-1.5 text-xs font-medium text-cue-800 mb-2">
                <Target className="w-3.5 h-3.5" />
                目标岗位
                <span className="text-red-500">*</span>
              </label>
              <input
                ref={positionRef}
                type="text"
                id="setup-position" value={position} aria-required aria-invalid={Boolean(positionError)} aria-describedby={positionError ? 'position-error' : undefined}
                onChange={(e) => {
                  setPosition(e.target.value);
                  if (positionError) setPositionError('');
                }}
                placeholder="如：高级后端工程师"
                className={`w-full px-3 py-2 text-sm bg-cue-100/50 border rounded-lg placeholder:text-cue-400 text-cue-900 focus:outline-none focus:ring-2 transition-colors ${
                  positionError
                    ? 'border-red-400 focus:ring-red-300'
                    : 'border-cue-200 focus:ring-cue-300 focus:border-cue-300'
                }`}
              />
              {positionError && (
                <p id="position-error" className="mt-1 text-xs text-red-600">{positionError}</p>
              )}
            </div>
          </div>

          {/* 岗位 JD（改为可选） */}
          <div>
            <label htmlFor="setup-jd" className="flex items-center gap-1.5 text-xs font-medium text-cue-800 mb-2">
              <FileText className="w-3.5 h-3.5" />
              岗位 JD
              <span className="text-cue-400 text-[10px] ml-1">（可选）</span>
            </label>
            <textarea
              id="setup-jd" value={jd}
              onChange={(e) => setJd(e.target.value)}
              placeholder="请粘贴完整的岗位描述（Job Description）..."
              rows={3}
              className="w-full px-3 py-2 text-sm bg-cue-100/50 border border-cue-200 rounded-lg resize-none placeholder:text-cue-400 text-cue-900 focus:outline-none focus:ring-2 focus:ring-cue-300 focus:border-cue-300 transition-colors"
            />
          </div>

          {/* 个人简历 */}
          <div>
            <label htmlFor="setup-resume" className="flex items-center gap-1.5 text-xs font-medium text-cue-800 mb-2">
              <FileText className="w-3.5 h-3.5" />
              个人简历
              <span className="text-cue-400 text-[10px] ml-1">（可选）</span>
            </label>
            <textarea
              id="setup-resume" value={resume}
              onChange={(e) => setResume(e.target.value)}
              placeholder="请粘贴你的简历内容（文字版）..."
              rows={4}
              className="w-full px-3 py-2 text-sm bg-cue-100/50 border border-cue-200 rounded-lg resize-none placeholder:text-cue-400 text-cue-900 focus:outline-none focus:ring-2 focus:ring-cue-300 focus:border-cue-300 transition-colors"
            />
            <div className="mt-2 flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleImportResume}
                disabled={isImportingResume || !isTauri()}
                title={isTauri() ? '从文件导入简历' : '文件导入需使用桌面端'}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs bg-cue-100 text-cue-700 border border-cue-300 rounded-lg hover:bg-cue-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isImportingResume ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                {isImportingResume ? '导入中...' : '导入 PDF / Markdown'}
              </button>
              {resume && !isImportingResume && (
                <span className="text-[11px] text-cue-500">
                  已填入 {resume.length} 字符
                </span>
              )}
            </div>
            {resumeImportError && (
              <p className="mt-1.5 text-xs text-red-500">{resumeImportError}</p>
            )}
          </div>

        </div>

        {/* 底部按钮 */}
        <div className="flex items-center justify-end gap-2 p-4 border-t border-cue-200 flex-shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs text-cue-700 hover:bg-cue-100 rounded-lg transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSubmit}
            className="px-4 py-2 text-xs bg-cue-600 text-white rounded-lg hover:bg-cue-700 transition-colors flex items-center gap-1.5"
          >
            <Briefcase className="w-3.5 h-3.5" />
            {submitLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
