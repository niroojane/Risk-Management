import { cn } from '@/utils/cn';

export interface AssetLabelProps {
  text: string;
  /** Full name of the asset (useAssetNames); nothing is added when missing */
  name?: string | null;
  alignRight?: boolean;
}

/** A ticker with the asset's full name under it (table rows and column headers) */
export const AssetLabel = ({ text, name, alignRight }: AssetLabelProps) => {
  if (!name || name === text) return <>{text}</>;
  return (
    <div className={cn('flex flex-col leading-tight', alignRight && 'items-end')}>
      <span>{text}</span>
      <span
        className="max-w-48 truncate text-[10px] font-normal text-muted-foreground"
        title={name}
      >
        {name}
      </span>
    </div>
  );
};
