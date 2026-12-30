import React, { useMemo, useState } from 'react';
import { Award, CalendarDays, Flame } from 'lucide-react';
import type { Heatmap180dCell } from '../types';

interface StudyStreakHeatmapCardProps {
  streakDays: number;
  longestStreakDays: number;
  heatmap180d: Heatmap180dCell[];
}

const CELL_SIZE = 12;
const CELL_GAP = 3;
const STEP = CELL_SIZE + CELL_GAP;
const LEFT_LABEL_WIDTH = 28;
const TOP_LABEL_HEIGHT = 18;

const LEVEL_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'fill-slate-200/80 dark:fill-slate-800',
  1: 'fill-emerald-200 dark:fill-emerald-950/90',
  2: 'fill-emerald-400 dark:fill-emerald-700',
  3: 'fill-emerald-500 dark:fill-emerald-500',
  4: 'fill-emerald-700 dark:fill-emerald-400',
};

const WEEKDAY_LABELS: Array<{ row: number; text: string }> = [
  { row: 1, text: '一' },
  { row: 3, text: '三' },
  { row: 5, text: '五' },
];

function getWeekdayIndex(isoDate: string): number {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? 0 : d.getUTCDay(); // 0 = Sunday .. 6 = Saturday
}

export const StudyStreakHeatmapCard: React.FC<StudyStreakHeatmapCardProps> = ({
  streakDays,
  longestStreakDays,
  heatmap180d,
}) => {
  const [selectedCell, setSelectedCell] = useState<Heatmap180dCell | null>(null);

  const { columns, monthLabels, activeDays180d, totalMinutes180d } = useMemo(() => {
    if (!heatmap180d || heatmap180d.length === 0) {
      return {
        columns: [] as Array<Array<Heatmap180dCell | null>>,
        monthLabels: [] as Array<{ col: number; label: string }>,
        activeDays180d: 0,
        totalMinutes180d: 0,
      };
    }

    const firstWeekday = getWeekdayIndex(heatmap180d[0].date);
    const padded: Array<Heatmap180dCell | null> = [
      ...Array.from({ length: firstWeekday }, () => null),
      ...heatmap180d,
    ];
    const cols: Array<Array<Heatmap180dCell | null>> = [];
    for (let i = 0; i < padded.length; i += 7) {
      const slice = padded.slice(i, i + 7);
      while (slice.length < 7) slice.push(null);
      cols.push(slice);
    }

    const labels: Array<{ col: number; label: string }> = [];
    let lastMonth = '';
    cols.forEach((colCells, colIdx) => {
      const firstValid = colCells.find((c) => c !== null);
      if (!firstValid) return;
      const monthKey = firstValid.date.slice(0, 7);
      if (monthKey !== lastMonth) {
        const monthNum = Number(firstValid.date.slice(5, 7));
        if (labels.length === 0 || colIdx - labels[labels.length - 1].col >= 3) {
          labels.push({ col: colIdx, label: `${monthNum}月` });
        }
        lastMonth = monthKey;
      }
    });

    let validDays = 0;
    let totalMins = 0;
    for (const c of heatmap180d) {
      totalMins += c.minutes;
      if (c.minutes >= 15) validDays += 1;
    }

    return {
      columns: cols,
      monthLabels: labels,
      activeDays180d: validDays,
      totalMinutes180d: totalMins,
    };
  }, [heatmap180d]);

  const svgWidth = LEFT_LABEL_WIDTH + Math.max(1, columns.length) * STEP + 4;
  const svgHeight = TOP_LABEL_HEIGHT + 7 * STEP + 4;

  const latestCell = heatmap180d.length > 0 ? heatmap180d[heatmap180d.length - 1] : null;
  const activeCell = selectedCell || latestCell;

  return (
    <section className="academic-card rounded-2xl p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex flex-wrap items-center gap-3">
          <div
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border ${
              streakDays > 0
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            <Flame className="w-4 h-4 shrink-0" />
            <span className="text-xs font-semibold tabular-nums">
              连续打卡 <strong className="text-sm">{streakDays}</strong> 天
            </span>
          </div>

          <div className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)] tabular-nums">
            <Award className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
            <span>
              历史最长 <strong className="text-[var(--text-primary)]">{longestStreakDays}</strong> 天
            </span>
          </div>

          <div className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)] tabular-nums">
            <CalendarDays className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>
              近 180 天有效打卡{' '}
              <strong className="text-[var(--text-primary)]">{activeDays180d}</strong> 天（累计{' '}
              {Math.round((totalMinutes180d / 60) * 10) / 10}h）
            </span>
          </div>
        </div>

        <div className="text-xs text-[var(--text-muted)] tabular-nums">
          {activeCell ? (
            <span>
              {activeCell.date}：有效学习{' '}
              <strong className="text-[var(--text-primary)]">{activeCell.minutes}</strong> 分钟
              {activeCell.minutes >= 15 ? '（已达标打卡）' : '（未满 15 分钟）'}
            </span>
          ) : (
            <span>单日有效学习 ≥ 15 分钟计为打卡 1 天</span>
          )}
        </div>
      </div>

      {columns.length === 0 ? (
        <div className="py-6 text-center text-xs text-[var(--text-muted)]">
          暂无近 180 天学习打卡数据，完成一次计时或补录即可点亮今日方块。
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="overflow-x-auto pb-1">
            <svg
              width={svgWidth}
              height={svgHeight}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              role="img"
              aria-label="近 180 天学习打卡热力图"
              className="block select-none"
            >
              {/* 月份标签 */}
              {monthLabels.map((m) => (
                <text
                  key={`${m.col}-${m.label}`}
                  x={LEFT_LABEL_WIDTH + m.col * STEP}
                  y={12}
                  fontSize={10}
                  fill="var(--text-muted)"
                >
                  {m.label}
                </text>
              ))}

              {/* 星期标签 */}
              {WEEKDAY_LABELS.map((w) => (
                <text
                  key={w.row}
                  x={0}
                  y={TOP_LABEL_HEIGHT + w.row * STEP + 9.5}
                  fontSize={10}
                  fill="var(--text-muted)"
                >
                  {w.text}
                </text>
              ))}

              {/* 26~27 周网格方块 */}
              {columns.map((colCells, colIdx) =>
                colCells.map((cell, rowIdx) => {
                  if (!cell) return null;
                  const x = LEFT_LABEL_WIDTH + colIdx * STEP;
                  const y = TOP_LABEL_HEIGHT + rowIdx * STEP;
                  const isFocused = activeCell?.date === cell.date;
                  return (
                    <rect
                      key={cell.date}
                      x={x}
                      y={y}
                      width={CELL_SIZE}
                      height={CELL_SIZE}
                      rx={2.5}
                      ry={2.5}
                      className={`${LEVEL_CLASSES[cell.level]} cursor-pointer transition-opacity hover:opacity-85 ${
                        isFocused ? 'stroke-[var(--accent)] stroke-[1.5]' : ''
                      }`}
                      onMouseEnter={() => setSelectedCell(cell)}
                      onClick={() => setSelectedCell(cell)}
                    >
                      <title>
                        {`${cell.date}：${cell.minutes} 分钟${
                          cell.minutes >= 15 ? '（有效打卡）' : ''
                        }`}
                      </title>
                    </rect>
                  );
                })
              )}
            </svg>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span>口径：单日 study_sessions 累计 ≥ 15 分钟记有效打卡 1 天</span>
            <div className="inline-flex items-center gap-1.5">
              <span>少</span>
              {([0, 1, 2, 3, 4] as const).map((lvl) => (
                <svg key={lvl} width={11} height={11} aria-hidden="true">
                  <rect width={11} height={11} rx={2} className={LEVEL_CLASSES[lvl]} />
                </svg>
              ))}
              <span>多</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
