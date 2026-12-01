import {
  ArrowRight,
  AudioLines,
  BriefcaseBusiness,
  Code2,
  CornerUpLeft,
  Layers3,
  UserRound,
} from 'lucide-react';
import type { PromptMode } from '../../store/config';

const modeLabels: Record<PromptMode, string> = {
  assistant: '助手模式',
  cheat: '极速模式',
  interviewer: '面试官模式',
};

const starters = [
  { title: '自我介绍', question: '如何用一分钟介绍我的经历和优势？', icon: UserRound },
  { title: '项目复盘', question: '如何讲清一个项目中最有挑战的技术决策？', icon: Layers3 },
  { title: '技术问答', question: '接口响应突然变慢，你会如何定位问题？', icon: Code2 },
];

interface Props {
  mode: PromptMode;
  desktop: boolean;
  onSetup: () => void;
  onChoose: (question: string) => void;
}

export function WorkspaceWelcome({ mode, desktop, onSetup, onChoose }: Props) {
  const interview = mode === 'interviewer';
  return (
    <div className="welcome">
      <section className="studio-hero" aria-labelledby="welcome-title">
        <div className="hero-copy">
          <span className="hero-mode">
            <AudioLines size={15} />
            {modeLabels[mode]}
          </span>
          <h1 id="welcome-title">{interview ? '开始模拟面试' : '从一道问题开始'}</h1>
          <p>
            {interview
              ? '填写岗位和简历，让 AI 面试官围绕你的经历提问。'
              : '输入或录下面试题，和 AI 一起梳理回答思路。'}
          </p>
          <button className="hero-button" onClick={onSetup}>
            <BriefcaseBusiness size={15} />
            {interview && desktop ? '设置并开始' : '填写面试背景'}
            <ArrowRight size={14} />
          </button>
        </div>
      </section>
      {!interview && (
        <section className="starters" aria-labelledby="starters-title">
          <h2 id="starters-title">练习题</h2>
          <div className="starter-list">
            {starters.map(({ title, question, icon: Icon }) => (
              <button key={title} className="starter" onClick={() => onChoose(question)}>
                <span className="starter-icon">
                  <Icon size={19} />
                </span>
                <span className="starter-copy">
                  <strong>{title}</strong>
                  <span>{question}</span>
                </span>
                <CornerUpLeft size={15} className="starter-arrow" aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
