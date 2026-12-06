import type { IconName } from './Icon';
import { Icon } from './Icon';

export interface TabItem {
  id: string;
  label: string;
  icon: IconName;
  badge?: string;
}

export function Tabs({
  items,
  value,
  onChange,
  ariaLabel = '表示切り替え',
}: {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel}>
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`tab-btn${active ? ' active' : ''}`}
            onClick={() => onChange(item.id)}
          >
            <span className="tab-ico" aria-hidden="true">
              <Icon name={item.icon} size={14} />
            </span>
            <span>{item.label}</span>
            {item.badge ? <span className="tab-badge">{item.badge}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
