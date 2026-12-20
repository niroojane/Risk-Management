import type { ReactNode } from 'react';

export interface ChartHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}

/**
 * Title of a chart, on a fixed height (title + one subtitle line, both cut with '…' and
 * shown whole on hover): charts side by side keep their plots aligned.
 */
export const ChartHeader = ({ title, subtitle, actions }: ChartHeaderProps) => (
  <div className="flex h-10 items-start justify-between gap-2">
    <div className="min-w-0">
      <h3 className="truncate text-sm font-semibold text-foreground" title={title}>
        {title}
      </h3>
      {subtitle && (
        <p className="truncate text-xs text-muted-foreground" title={subtitle}>
          {subtitle}
        </p>
      )}
    </div>
    {actions && <div className="shrink-0">{actions}</div>}
  </div>
);
