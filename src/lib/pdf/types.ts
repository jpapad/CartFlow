/**
 * A run of text on a PDF page, in PDF user-space units (origin bottom-left, y grows upwards).
 * Items on the same baseline are merged into one segment unless separated by a wide gap
 * (typically a column gutter), so a multi-column catalogue page yields separate segments per column.
 */
export type Segment = { t: string; x: number; y: number; w: number; h: number };

export type PageText = { page: number; segments: Segment[] };
