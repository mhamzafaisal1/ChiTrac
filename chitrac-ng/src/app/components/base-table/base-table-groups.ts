export interface BaseTableGroup {
  key: string;
  summary: Record<string, any>;
  details: Record<string, any>[];
  expandable?: boolean;
}

export interface BaseTableGroupRow {
  key: string;
  id: string;
  rank: number;
  kind: 'summary' | 'detail' | 'empty-detail';
  summary: Record<string, any>;
  expanded: boolean;
  expandable: boolean;
  detailCount: number;
  singleItem: string;
}

export function isReportGroupExpandable(group: BaseTableGroup): boolean {
  return group.expandable !== false && group.details.length !== 1;
}

function singleItemLabel(group: BaseTableGroup): string {
  return group.details.length === 1 ? String(group.details[0]['Item'] || 'Unknown Item') : '';
}

export function groupBadge(singleItem: string, count: number): string {
  return singleItem || (count ? count + ' items' : '');
}

// Match the grid cell and BaseTableGroupCellComponent, including the space between flex children.
export function reportGroupContentWidth(groups: BaseTableGroup[], identity: string): number {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return 0;
  const gap = 8;
  const icon = 20;
  const badgePadding = 6;
  const widths = new Map<string, number>();
  const measure = (value: unknown, font: string): number => {
    const text = String(value ?? '');
    const key = font + ':' + text;
    const cached = widths.get(key);
    if (cached !== undefined) return cached;
    context.font = font + ' Montserrat, sans-serif';
    const width = context.measureText(text).width;
    widths.set(key, width);
    return width;
  };

  let widest = 0;
  for (const group of groups) {
    const expandable = isReportGroupExpandable(group);
    const badge = groupBadge(singleItemLabel(group), group.details.length);
    const summary = measure(group.summary[identity], '600 14px')
      + (expandable ? icon + gap : 0)
      + (badge ? gap + 2 * badgePadding + measure(badge, '700 12px') : 0);
    widest = Math.max(widest, summary);
    // Include collapsed items so expanding a row never changes the column width.
    if (expandable) {
      for (const detail of group.details) {
        widest = Math.max(widest, measure(detail['Item'], '400 14px'));
      }
    }
  }
  return Math.ceil(widest);
}

export function groupedTableRows(groups: BaseTableGroup[], expanded: Set<string>, identity: string): any[] {
  return groups.flatMap(group => {
    const expandable = isReportGroupExpandable(group);
    const wrap = (data: Record<string, any>, kind: BaseTableGroupRow['kind'], rank: number) => ({
      ...data,
      __baseTableGroup: {
        key: group.key, id: JSON.stringify([group.key, kind, rank]), kind, rank,
        summary: group.summary, expandable, expanded: expandable && expanded.has(group.key), detailCount: group.details.length,
        singleItem: singleItemLabel(group)
      } satisfies BaseTableGroupRow
    });
    const summary = wrap(group.summary, 'summary', 0);
    if (!expandable || !expanded.has(group.key)) return [summary];
    if (!group.details.length) return [summary, wrap({ [identity]: 'No item details' }, 'empty-detail', 1)];
    return [summary, ...group.details.map((detail, index) =>
      wrap({ ...detail, [identity]: detail['Item'] }, 'detail', index + 1))];
  });
}
