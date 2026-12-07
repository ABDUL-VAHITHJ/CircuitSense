import { useState } from 'react';
import type { Solution, Step } from '../solver/types';
import { fmtEng } from '../model/units';
import { EquivFigure } from './EquivFigure';
import { InlineRich, RichText, TeX } from './RichText';

interface Props {
  solution: Solution | null;
  error: string | null;
  stale: boolean;
  onHighlight: (ids: string[]) => void;
  onExplain: (step: Step, index: number) => void;
  aiReady: boolean;
}

function StepCard({ step, index, onHighlight, onExplain, aiReady, nested }: { step: Step; index: string; onHighlight: Props['onHighlight']; onExplain?: () => void; aiReady: boolean; nested?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={`step ${step.kind ?? ''} ${nested ? 'nested' : ''}`}
      onMouseEnter={() => step.highlight?.length && onHighlight(step.highlight)}
      onMouseLeave={() => onHighlight([])}
    >
      <div className="step-head">
        <span className="step-num">{step.kind === 'check' ? '✓' : index}</span>
        <span className="step-title">
          <InlineRich text={step.title} />
        </span>
        {onExplain && aiReady && (
          <button className="link small" onClick={onExplain} title="Ask the tutor to explain this step in simpler words">
            Explain simpler
          </button>
        )}
      </div>
      {step.text && <RichText text={step.text} />}
      {step.math?.map((m, i) => (
        <div className="eq" key={i}>
          <TeX tex={m} display />
        </div>
      ))}
      {step.figure && <EquivFigure f={step.figure} />}
      {step.tip && (
        <div className="tip">
          <span>💡</span> <InlineRich text={step.tip} />
        </div>
      )}
      {step.sub && step.sub.length > 0 && (
        <div className="substeps">
          <button className="link" onClick={() => setOpen(!open)}>
            {open ? '▾ Hide' : '▸ Show'} the working ({step.sub.length} step{step.sub.length > 1 ? 's' : ''})
          </button>
          {open && step.sub.map((s, i) => <StepCard key={i} step={s} index={`${index}.${i + 1}`} onHighlight={onHighlight} aiReady={aiReady} nested />)}
        </div>
      )}
    </div>
  );
}

export function SolutionPanel({ solution, error, stale, onHighlight, onExplain, aiReady }: Props) {
  const [showTable, setShowTable] = useState(false);
  if (error)
    return (
      <div className="solution">
        <div className="error-box">
          <strong>Can't solve yet</strong>
          <RichText text={error} />
        </div>
      </div>
    );
  if (!solution)
    return (
      <div className="solution empty">
        <div className="empty-hint">
          <h3>Your step-by-step solution appears here</h3>
          <ol>
            <li>Upload a circuit picture (or start from an example, or draw one).</li>
            <li>Check the drawing against your picture and fix anything wrong.</li>
            <li>Pick the analysis (DC, AC phasors, transient or two-port), what to find and the method on the left.</li>
            <li>Press <strong>Run</strong>.</li>
          </ol>
        </div>
      </div>
    );
  return (
    <div className={`solution ${stale ? 'stale' : ''}`}>
      {stale && <div className="stale-note">The circuit or options changed. Press Run to update the solution.</div>}
      <div className="method-card">
        {solution.domainLabel && <div className="domain-tag">{solution.domainLabel}</div>}
        <div className="method-name">{solution.methodName}</div>
        <RichText text={solution.why} />
      </div>
      {solution.warnings.map((w, i) => (
        <div className="warn" key={i}>
          <RichText text={w} />
        </div>
      ))}
      {solution.answers.length > 0 && (
        <div className="answer-card">
          <div className="answer-title">Answer</div>
          {solution.answers.map((a, i) => (
            <div key={i} className="answer-row">
              <TeX tex={`${a.label} = `} />
              <strong>{a.text ?? fmtEng(a.value, a.unit)}</strong>
              {a.note && <span className="note">({a.note})</span>}
            </div>
          ))}
        </div>
      )}
      <div className="steps">
        {solution.steps.map((s, i) => (
          <StepCard key={i} step={s} index={String(i + 1)} onHighlight={onHighlight} onExplain={() => onExplain(s, i)} aiReady={aiReady} />
        ))}
      </div>
      {(solution.nodeVoltages.length > 0 || solution.table.length > 0) && (
      <div className="table-wrap">
        <button className="link" onClick={() => setShowTable(!showTable)}>
          {showTable ? '▾' : '▸'} All node voltages and branch values
        </button>
        {showTable && (
          <>
            <table>
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Voltage</th>
                </tr>
              </thead>
              <tbody>
                {solution.nodeVoltages.map((n) => (
                  <tr key={n.name}>
                    <td>{n.name}</td>
                    <td>{n.text ?? fmtEng(n.value, 'V')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table>
              <thead>
                <tr>
                  <th>Element</th>
                  <th>From → to</th>
                  <th>Voltage</th>
                  <th>Current</th>
                  <th>Power</th>
                </tr>
              </thead>
              <tbody>
                {solution.table.map((r) => (
                  <tr key={r.id} onMouseEnter={() => onHighlight([r.id])} onMouseLeave={() => onHighlight([])}>
                    <td>
                      {r.label} <span className="muted">({r.valueText ?? fmtEng(r.value, r.type === 'R' ? 'Ω' : r.type === 'V' ? 'V' : 'A')})</span>
                    </td>
                    <td>
                      {r.from} → {r.to}
                    </td>
                    <td>{r.vText ?? fmtEng(r.voltage, 'V')}</td>
                    <td>{r.iText ?? fmtEng(r.current, 'A')}</td>
                    <td>
                      {r.pText ?? (
                        <>
                          {fmtEng(Math.abs(r.power), 'W')} <span className="muted">{Math.abs(r.power) < 1e-12 ? '' : r.power > 0 ? 'absorbed' : 'delivered'}</span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">
              {solution.tableNote ?? 'Sign convention: voltage = V(from) − V(to); current is positive when it flows from → to through the element.'}
            </p>
          </>
        )}
      </div>
      )}
    </div>
  );
}
