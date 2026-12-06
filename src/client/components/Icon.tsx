export type IconName =
  | 'grid'
  | 'check'
  | 'wrench'
  | 'list'
  | 'link'
  | 'shield'
  | 'logout'
  | 'refresh'
  | 'alert'
  | 'plus'
  | 'clock'
  | 'building'
  | 'file'
  | 'users'
  | 'arrowUp'
  | 'arrowDown'
  | 'spark';

const PATHS: Record<IconName, string> = {
  grid: 'M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z',
  check: 'M4 10.5l3.5 3.5L16 5.5',
  wrench: 'M12.5 3.5a4 4 0 0 0-5.2 5.2L3 13v4h4l4.3-4.3a4 4 0 0 0 5.2-5.2l-2.4 2.4-2.1-2.1z',
  list: 'M4 5h12M4 10h12M4 15h12',
  link: 'M8 12l4-4M7 13l-1 1a2.8 2.8 0 0 0 4 4l2-2M13 7l1-1a2.8 2.8 0 0 1 4 4l-2 2',
  shield: 'M10 2.5l6 2v5c0 4-2.5 6.5-6 8-3.5-1.5-6-4-6-8v-5z',
  logout: 'M8 3H4v14h4M12 6l4 4-4 4M16 10H8',
  refresh: 'M16 10a6 6 0 1 1-1.8-4.3M16 4v4h-4',
  alert: 'M10 3l7 14H3zM10 8v4M10 15h.01',
  plus: 'M10 4v12M4 10h12',
  clock: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM10 6v4l2.5 1.5',
  building: 'M4 17V5l6-2v14M10 17h7V9h-7M7 7h.01M7 10h.01M7 13h.01M13 11h.01M13 14h.01',
  file: 'M5 3h7l3 3v11H5zM12 3v4h3M8 11h4M8 14h4',
  users:
    'M7 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM2.5 16c0-2.2 2-4 4.5-4s4.5 1.8 4.5 4M13 9a2.2 2.2 0 1 0 0-4.4M13.5 12c2 .4 3.5 1.9 3.5 4',
  arrowUp: 'M10 16V4M5 9l5-5 5 5',
  arrowDown: 'M10 4v12M5 11l5 5 5-5',
  spark: 'M10 3l1.5 5.5L17 10l-5.5 1.5L10 17l-1.5-5.5L3 10l5.5-1.5z',
};

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
