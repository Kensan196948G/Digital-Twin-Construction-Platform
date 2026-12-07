import { useMemo, useState } from 'react';
import type { DashboardDto, ElementListDto, MeDto, ProgressEventDto } from '../../shared/types';
import { api } from '../api';
import { messageOf, useApiData, useToast } from '../hooks';
import type { ProjectLite } from '../components/AppShell';
import { ErrorPanel, PageHeader, SkeletonPanel, Spinner, Toast } from '../components/States';
import { PendingList } from '../components/DashboardParts';
import { Tabs, type TabItem } from '../components/Tabs';
import { EVENT_LABEL, formatDate, formatOku, ruleEventOptions, RULE_LABEL } from '../format';
import { Icon } from '../components/Icon';

interface ProgressData {
  dashboard: DashboardDto;
  elements: ElementListDto;
  events: ProgressEventDto[];
}

const STATUS_LABEL: Record<ProgressEventDto['status'], string> = {
  pending: '承認待ち',
  approved: '承認済み',
  rejected: '却下',
};

type ProgressTab = 'submit' | 'history';

const PROGRESS_TABS: TabItem[] = [
  { id: 'submit', label: '起票・承認待ち', icon: 'check' },
  { id: 'history', label: '最近の起票', icon: 'clock' },
];

export function ProgressPage({ project, me }: { project: ProjectLite; me: MeDto }) {
  const { data, loading, error, refresh } = useApiData<ProgressData>(async () => {
    const [dashboard, elements, events] = await Promise.all([
      api.dashboard(project.id),
      api.elements(project.id),
      api.events(project.id),
    ]);
    return { dashboard, elements, events: events.events };
  }, [project.id]);
  const toast = useToast();
  const [tab, setTab] = useState<ProgressTab>('submit');

  const [elementId, setElementId] = useState('');
  const [eventType, setEventType] = useState<'start' | 'complete' | 'quantity'>('complete');
  const [quantity, setQuantity] = useState('');
  const [occurredOn, setOccurredOn] = useState(project.asOfDate);
  const [note, setNote] = useState('');
  const [evidenceRef, setEvidenceRef] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const selected = useMemo(
    () => data?.elements.elements.find((element) => element.id === elementId) ?? null,
    [data, elementId],
  );
  const rule = selected?.rule ?? '0_100';
  const options = ruleEventOptions(rule);
  const grouped = useMemo(() => {
    const map = new Map<string, ElementListDto['elements']>();
    for (const element of data?.elements.elements ?? []) {
      const list = map.get(element.workType) ?? [];
      list.push(element);
      map.set(element.workType, list);
    }
    return [...map.entries()];
  }, [data]);

  function chooseElement(nextId: string) {
    setElementId(nextId);
    const element = data?.elements.elements.find((item) => item.id === nextId);
    if (!element) return;
    const nextOptions = ruleEventOptions(element.rule);
    if (!nextOptions.includes(eventType)) setEventType(nextOptions[0] ?? 'complete');
    if (nextOptions[0] === 'quantity') setQuantity('');
    setErrors({});
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    if (!elementId) nextErrors.elementId = '部材を選択してください';
    if (!occurredOn) nextErrors.occurredOn = '完了日を入力してください';
    if (eventType === 'quantity') {
      const value = Number(quantity);
      if (!Number.isFinite(value) || value <= 0) {
        nextErrors.quantity = '数量比率の工種では1以上の数量が必要です';
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const result = await api.submitEvent(project.id, {
        elementId,
        eventType,
        quantity: eventType === 'quantity' ? Number(quantity) : null,
        occurredOn,
        note,
        evidenceRef,
      });
      await refresh();
      setQuantity('');
      setNote('');
      setEvidenceRef('');
      toast.show({
        tone: 'ok',
        title: '承認依頼を起票しました',
        body: `イベント ${result.event.id.slice(0, 12)}… は承認待ちです。承認するとEVに反映されます。`,
      });
    } catch (submitError) {
      toast.show({ tone: 'bad', title: '起票に失敗しました', body: messageOf(submitError) });
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: string, decision: 'approve' | 'reject') {
    setBusyId(id);
    try {
      const next = decision === 'approve' ? await api.approveEvent(id) : await api.rejectEvent(id);
      await refresh();
      toast.show({
        tone: 'ok',
        title: decision === 'approve' ? '承認しました' : '却下しました',
        body: `EV ${formatOku(next.metrics.ev)} / 判定 ${next.judgment.label}。`,
      });
    } catch (actionError) {
      toast.show({ tone: 'bad', title: '操作に失敗しました', body: messageOf(actionError) });
    } finally {
      setBusyId(null);
    }
  }

  const header = (
    <PageHeader
      kicker="PROGRESS"
      title="完了確定"
      lead="日報・写真・検査記録に基づいて部材の完了を起票し、所長が承認する。承認時点でEVが計上されます。"
      actions={
        <>
          <span className="badge demo">DEMO DATA</span>
          <span className="badge">基準日 {data?.dashboard.asOf ?? project.asOfDate}</span>
          <span className="badge">承認待ち {data?.dashboard.pending.count ?? 0}件</span>
        </>
      }
    />
  );

  if (loading && !data) {
    return (
      <>
        {header}
        <div className="grid-2">
          <SkeletonPanel rows={6} />
          <SkeletonPanel rows={5} />
        </div>
      </>
    );
  }

  if (error && !data) {
    return (
      <>
        {header}
        <ErrorPanel message={error} onRetry={() => void refresh()} />
      </>
    );
  }

  if (!data) return <>{header}</>;

  const afterAsOf = occurredOn > data.dashboard.asOf;

  return (
    <div className={`page progress-page tab-${tab}`}>
      {header}
      {toast.toast ? (
        <Toast tone={toast.toast.tone} title={toast.toast.title} onClose={toast.clear}>
          {toast.toast.body}
        </Toast>
      ) : null}

      <Tabs
        items={PROGRESS_TABS}
        value={tab}
        onChange={(id) => setTab(id as ProgressTab)}
        ariaLabel="起票と履歴"
      />

      <div
        className="grid-2 progress-grid"
        style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)' }}
      >
        <div className="card pad">
          <div className="section-head" style={{ margin: '0 0 12px' }}>
            <h2>完了確定を起票</h2>
            <span className="hint">入力者: 現場担当</span>
          </div>
          <form onSubmit={submit} noValidate>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="element">
                  部材<span className="req">必須</span>
                </label>
                <select
                  id="element"
                  value={elementId}
                  onChange={(event) => chooseElement(event.target.value)}
                  aria-invalid={errors.elementId ? true : undefined}
                >
                  <option value="">選択してください</option>
                  {grouped.map(([workType, elements]) => (
                    <optgroup key={workType} label={workType}>
                      {elements.map((element) => (
                        <option key={element.id} value={element.id}>
                          {element.name}（{formatOku(element.amount)}）
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {errors.elementId ? <span className="field-error">{errors.elementId}</span> : null}
                <span className="help">BIM部材IDと予算が紐づけ済みの部材のみ選択できます</span>
              </div>

              <div className="field">
                <label htmlFor="eventType">
                  イベント<span className="req">必須</span>
                </label>
                <select
                  id="eventType"
                  value={eventType}
                  onChange={(event) =>
                    setEventType(event.target.value as 'start' | 'complete' | 'quantity')
                  }
                >
                  {options.map((option) => (
                    <option key={option} value={option}>
                      {EVENT_LABEL[option]}
                      {option === 'start' ? '（50%）' : option === 'complete' ? '（100%）' : ''}
                    </option>
                  ))}
                </select>
                <span className="help">
                  工種ルール {RULE_LABEL[rule]} に合わせて選択肢を制御しています
                </span>
              </div>

              <div className="field">
                <label htmlFor="occurredOn">
                  完了日<span className="req">必須</span>
                </label>
                <input
                  id="occurredOn"
                  type="date"
                  value={occurredOn}
                  onChange={(event) => setOccurredOn(event.target.value)}
                  aria-invalid={errors.occurredOn ? true : undefined}
                />
                {errors.occurredOn ? (
                  <span className="field-error">{errors.occurredOn}</span>
                ) : null}
                {afterAsOf ? (
                  <span className="field-warn">
                    基準日 {data.dashboard.asOf} より後のため、現在の指標には反映されません
                  </span>
                ) : null}
              </div>

              <div className="field">
                <label htmlFor="quantity">数量</label>
                <input
                  id="quantity"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  disabled={eventType !== 'quantity'}
                  placeholder={eventType === 'quantity' ? '例: 40' : '数量比率のみ'}
                  aria-invalid={errors.quantity ? true : undefined}
                />
                {errors.quantity ? <span className="field-error">{errors.quantity}</span> : null}
                {selected ? (
                  <span className="help">
                    全体数量 {selected.quantity} {selected.unit} ・ 現在 {selected.progressPct}%
                  </span>
                ) : null}
              </div>

              <div className="field span-2">
                <label htmlFor="note">証跡・メモ</label>
                <textarea
                  id="note"
                  value={note}
                  maxLength={500}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="検査記録・写真・図面版などの根拠"
                />
              </div>
              <div className="field span-2">
                <label htmlFor="evidenceRef">証跡参照（任意）</label>
                <input
                  id="evidenceRef"
                  value={evidenceRef}
                  maxLength={500}
                  onChange={(event) => setEvidenceRef(event.target.value)}
                  placeholder="例: demo://evidence/2026-09-30-slab"
                />
              </div>
            </div>

            {selected ? (
              <div className="selected-element">
                <div>
                  <div className="mini-k">選択中の部材</div>
                  <div className="selected-name">{selected.name}</div>
                  <div className="note">
                    {selected.workType} ・ {selected.floor} ・ 予算 {formatOku(selected.amount)} ・
                    ルール {RULE_LABEL[selected.rule]} ・ 現在 {selected.progressPct}%
                  </div>
                </div>
                <div className="selected-ev">
                  <div className="mini-k">現在EV</div>
                  <div className="mini-v">{formatOku(selected.evAmount)}</div>
                </div>
              </div>
            ) : null}

            <div className="form-foot">
              <button
                type="button"
                onClick={() => {
                  setElementId('');
                  setNote('');
                  setEvidenceRef('');
                  setErrors({});
                }}
              >
                クリア
              </button>
              <button type="submit" className="primary" disabled={busy}>
                {busy ? <Spinner /> : <Icon name="check" size={14} />} 承認依頼を起票
              </button>
            </div>
          </form>
        </div>

        <div className="card pad">
          <div className="section-head" style={{ margin: '0 0 8px' }}>
            <h2>承認待ち</h2>
            <span className="hint">{data.dashboard.pending.count}件</span>
          </div>
          <PendingList
            items={data.dashboard.pending.items}
            busyId={busyId}
            onDecide={decide}
            canApprove={me.role === 'admin'}
          />
          <div className="note">
            承認・却下は監査ログに記録されます。承認すると当日のスナップショットを再計算します。
          </div>
        </div>
      </div>

      <div className="history-section">
        <div className="section-head">
          <h2>最近の起票</h2>
          <span className="hint">直近8件 / 全{data.events.length}件 ・ 承認待ちを含む</span>
        </div>
        <div className="card table-card">
          {data.events.length === 0 ? (
            <div className="pad">
              <div className="empty">
                <div className="big">
                  <Icon name="clock" size={24} />
                </div>
                <b>完了確定はまだありません</b>
                <div className="empty-body">最初の部材を起票すると、ここに履歴が表示されます。</div>
              </div>
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>部材</th>
                  <th>イベント</th>
                  <th>完了日</th>
                  <th>数量</th>
                  <th>状態</th>
                  <th>起票者 / 承認者</th>
                  <th>メモ</th>
                </tr>
              </thead>
              <tbody>
                {data.events.slice(0, 8).map((event) => (
                  <tr key={event.id}>
                    <td>{event.elementName}</td>
                    <td>{EVENT_LABEL[event.eventType]}</td>
                    <td className="num">{formatDate(event.occurredOn)}</td>
                    <td className="num">{event.quantity ?? '—'}</td>
                    <td>
                      <span
                        className={`pill ${
                          event.status === 'approved'
                            ? 'ok'
                            : event.status === 'pending'
                              ? 'warn'
                              : 'bad'
                        }`}
                      >
                        {STATUS_LABEL[event.status]}
                      </span>
                    </td>
                    <td className="m">
                      {event.submittedBy} / {event.approvedBy ?? '—'}
                    </td>
                    <td className="m">{event.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
