import type { EvRuleType, Judgment } from '../shared/types';

export function formatOku(yen: number, digits = 2): string {
  const value = yen / 100_000_000;
  const fixed = value.toFixed(digits);
  const trimmed = digits > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
  return `${trimmed}億円`;
}

export function formatYen(yen: number): string {
  return `${Math.round(yen).toLocaleString('ja-JP')}円`;
}

export function formatRatio(value: number, digits = 2): string {
  return value.toFixed(digits);
}

export function formatPercent(value: number, digits = 0): string {
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatSignedOku(yen: number, digits = 2): string {
  const prefix = yen > 0 ? '+' : yen < 0 ? '−' : '';
  return `${prefix}${formatOku(Math.abs(yen), digits)}`;
}

export function formatDate(iso: string): string {
  return iso.slice(0, 10).replaceAll('-', '/');
}

export function formatDateTime(iso: string): string {
  return iso.replace('T', ' ').slice(0, 16);
}

export const JUDGMENT_LABEL: Record<Judgment, string> = {
  normal: '計画どおり',
  watch: '要注意',
  action: '要対策',
};

export const RULE_LABEL: Record<EvRuleType, string> = {
  '0_100': '0/100',
  '50_50': '50/50',
  quantity: '数量比率',
  milestone: 'マイルストン',
};

export const EVENT_LABEL: Record<'start' | 'complete' | 'quantity', string> = {
  start: '着手',
  complete: '完了',
  quantity: '数量報告',
};

export function judgmentTone(level: Judgment): 'ok' | 'warn' | 'bad' {
  if (level === 'action') return 'bad';
  if (level === 'watch') return 'warn';
  return 'ok';
}

export function ruleEventOptions(rule: EvRuleType): Array<'start' | 'complete' | 'quantity'> {
  if (rule === '50_50') return ['start', 'complete'];
  if (rule === 'quantity') return ['quantity', 'complete'];
  return ['complete'];
}

export function deltaTone(value: number): 'ok' | 'warn' | 'bad' | 'neutral' {
  if (value > 0.002) return 'ok';
  if (value < -0.02) return 'bad';
  if (value < -0.002) return 'warn';
  return 'neutral';
}
