interface NavigationEventLike extends Event {
  readonly navigationType?: string;
}

interface NavigationLike extends EventTarget {
  readonly currentEntry?: { readonly url: string | null } | null;
}

declare global {
  interface Window {
    readonly navigation?: NavigationLike;
  }

  interface HighlightRegistry {
    highlightsFromPoint?(
      x: number,
      y: number
    ): Array<{ highlight: Highlight; ranges: Range[] }>;
  }
}

export type { NavigationEventLike, NavigationLike };
