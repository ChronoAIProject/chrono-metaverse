import { createContext } from 'react';

export type SelectedEntity = { spaceId: string; entityId: string };
export type ViewerTools = {
  selection(): SelectedEntity | null;
  focus(target: SelectedEntity): boolean;
};
export class ViewerToolBinding {
  current: ViewerTools | null = null;
  private listeners = new Set<() => void>();
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    listener();
    return () => {
      this.listeners.delete(listener);
    };
  }
  bind(viewer: ViewerTools) {
    this.current = viewer;
    for (const listener of this.listeners) listener();
    return () => {
      if (this.current === viewer) {
        this.current = null;
        for (const listener of this.listeners) listener();
      }
    };
  }
}
export const ViewerToolsContext = createContext<ViewerToolBinding | null>(null);
