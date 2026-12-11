import { useEffect, useRef } from 'react';
import type { AgentOrbState } from '../shared/types';

interface AiOrbProps {
  state: AgentOrbState;
  amplitude: number;
  onToggleListen: () => void;
  isListening: boolean;
}

const STATE_LABEL: Record<AgentOrbState, string> = {
  idle: 'Ready for command',
  listening: 'Listening to microphone',
  thinking: 'Planning structured actions',
  executing: 'Executing verified steps',
  speaking: 'Speaking response',
  awaiting_confirmation: 'Confirmation required',
  error: 'Attention required',
  stopped: 'Automation halted',
};

export function AiOrb({ state, amplitude, onToggleListen, isListening }: AiOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<AgentOrbState>(state);
  const ampRef = useRef<number>(amplitude);

  stateRef.current = state;
  ampRef.current = amplitude;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    const startTime = performance.now();

    const draw = (now: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = 280;
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const t = prefersReducedMotion ? 0 : (now - startTime) / 1000;
      const currentState = stateRef.current;
      const amp = ampRef.current;

      // Semantic monochrome + minimal accent palette
      const accentRgb =
        currentState === 'awaiting_confirmation'
          ? '217, 119, 6'
          : currentState === 'error' || currentState === 'stopped'
            ? '220, 38, 38'
            : '245, 247, 250';

      // Ambient halo
      const breath =
        currentState === 'listening'
          ? 1 + amp * 0.22 + Math.sin(t * 5) * 0.03
          : currentState === 'speaking'
            ? 1 + Math.abs(Math.sin(t * 7)) * 0.14
            : currentState === 'executing'
              ? 1 + Math.sin(t * 4) * 0.06
              : 1 + Math.sin(t * 1.4) * 0.03;

      const haloRadius = 114 * breath;
      const haloGrad = ctx.createRadialGradient(cx, cy, 24, cx, cy, haloRadius);
      haloGrad.addColorStop(0, `rgba(${accentRgb}, 0.22)`);
      haloGrad.addColorStop(0.55, `rgba(${accentRgb}, 0.07)`);
      haloGrad.addColorStop(1, 'rgba(6, 6, 8, 0)');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, haloRadius, 0, Math.PI * 2);
      ctx.fill();

      // Concentric precision rings
      const ringCount = 3;
      for (let r = 0; r < ringCount; r++) {
        const baseR = 56 + r * 20;
        const speed =
          currentState === 'thinking'
            ? (r % 2 === 0 ? 1.5 : -1.9)
            : currentState === 'executing'
              ? (r % 2 === 0 ? 2.4 : -2.2)
              : currentState === 'listening'
                ? (r % 2 === 0 ? 0.9 : -1.1)
                : (r % 2 === 0 ? 0.22 : -0.18);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * speed + r * 0.9);
        ctx.strokeStyle = `rgba(${accentRgb}, ${0.34 - r * 0.08})`;
        ctx.lineWidth = r === 0 ? 1.4 : 1;

        ctx.beginPath();
        const arcSpan = currentState === 'thinking' || currentState === 'executing' ? Math.PI * 1.25 : Math.PI * 1.65;
        ctx.arc(0, 0, baseR + (currentState === 'listening' ? amp * 10 : 0), 0, arcSpan);
        ctx.stroke();
        ctx.restore();
      }

      // Reactive waveform ring for listening & speaking
      const wavePoints = 72;
      const waveBase = 48;
      ctx.beginPath();
      for (let i = 0; i <= wavePoints; i++) {
        const angle = (i / wavePoints) * Math.PI * 2;
        let offset = Math.sin(angle * 4 + t * 2) * 1.6;
        if (currentState === 'listening') {
          offset =
            Math.sin(angle * 6 + t * 8) * (4 + amp * 14) +
            Math.cos(angle * 3 - t * 5) * (2 + amp * 8);
        } else if (currentState === 'speaking') {
          offset = Math.sin(angle * 8 + t * 10) * 6.5 + Math.cos(angle * 5 - t * 7) * 4;
        } else if (currentState === 'executing') {
          offset = Math.sin(angle * 12 + t * 9) * 3.5;
        }
        const radius = waveBase + offset;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(${accentRgb}, 0.72)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Inner architectural obsidian core sphere
      const coreGrad = ctx.createRadialGradient(cx - 12, cy - 14, 4, cx, cy, 42);
      coreGrad.addColorStop(0, `rgba(${accentRgb}, 0.92)`);
      coreGrad.addColorStop(0.28, 'rgba(180, 186, 198, 0.35)');
      coreGrad.addColorStop(0.75, 'rgba(18, 20, 25, 0.96)');
      coreGrad.addColorStop(1, 'rgba(8, 9, 12, 1)');
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, 38 * (1 + (currentState === 'listening' ? amp * 0.08 : 0)), 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${accentRgb}, 0.45)`;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(draw);
      }
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        onClick={onToggleListen}
        data-testid="ai-orb"
        data-orb-state={state}
        aria-label={isListening ? 'Stop voice listening' : 'Start voice listening'}
        className="group relative flex h-[280px] w-[280px] items-center justify-center rounded-full transition-transform duration-200 hover:scale-[1.015] active:scale-[0.985]"
      >
        <canvas
          ref={canvasRef}
          className="h-[280px] w-[280px] pointer-events-none"
          aria-hidden="true"
        />
        <span className="sr-only">{STATE_LABEL[state]}</span>
      </button>
      <p className="mt-2 text-sm font-medium tracking-wide text-[#E4E7EC]">
        {STATE_LABEL[state]}
      </p>
    </div>
  );
}
