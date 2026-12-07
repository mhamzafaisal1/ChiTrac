import type { ShiftBreakPayload, ShiftDocument } from '../services/shift.service';

export type DraftShift = Omit<ShiftDocument, '_id' | 'breaks'> & {
  breaks: Pick<ShiftBreakPayload, 'active' | 'startTime' | 'endTime'>[];
};

export type DraftUser = {
  username: string;
  email?: string;
  role: string;
  active: boolean;
  password?: string;
  usesDefaultPassword?: boolean;
};

/** Data operations for a Settings view when it is hosted inside first-run setup. */
export class SetupDraft<T> {
  constructor(
    readonly read: () => T[],
    private readonly write: (rows: T[]) => void,
    private readonly defaults: () => T[] | undefined,
    readonly locked: () => boolean,
  ) {}

  get canLoadDefaults(): boolean {
    return !this.locked() && this.read().length === 0 && Boolean(this.defaults()?.length);
  }

  loadDefaults(): void {
    const rows = this.defaults();
    if (this.canLoadDefaults && rows) this.write(structuredClone(rows));
  }

  save(previous: T | null, next: T): void {
    if (this.locked()) return;
    const rows = this.read();
    this.write(previous === null ? [...rows, next] : rows.map(row => row === previous ? next : row));
  }

  remove(previous: T): void {
    if (!this.locked()) this.write(this.read().filter(row => row !== previous));
  }
}

export function nextDraftId(rows: { id: number }[], minimum: number): number {
  const ids = new Set(rows.map(row => row.id));
  while (ids.has(minimum)) minimum++;
  return minimum;
}
