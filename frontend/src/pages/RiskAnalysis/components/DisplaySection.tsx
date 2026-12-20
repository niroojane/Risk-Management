import type { ReactNode } from 'react';
import { Segmented } from '@/components/ui';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { DisplayMode } from '@/store/workspaceStore';

interface DisplaySectionProps {
  /** Key of the table / chart choice, kept in the workspace */
  id: string;
  title: string;
  /** Under the title, e.g. the total of the table */
  subtitle?: string;
  table: ReactNode;
  chart: ReactNode;
}

const MODES: { value: DisplayMode; label: string }[] = [
  { value: 'chart', label: 'Chart' },
  { value: 'table', label: 'Table' },
];

/** A titled section shown as a chart or a table, with a switch between the two */
export const DisplaySection = ({ id, title, subtitle, table, chart }: DisplaySectionProps) => {
  const mode = (useWorkspaceStore((s) => s.displayModes[id]) ?? 'chart') as DisplayMode;
  const setMode = useWorkspaceStore((s) => s.setDisplayMode);
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        <Segmented value={mode} options={MODES} onChange={(m) => setMode(id, m)} />
      </div>
      {mode === 'chart' ? chart : table}
    </section>
  );
};
