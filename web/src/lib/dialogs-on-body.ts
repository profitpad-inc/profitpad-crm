import { createContext } from 'react';

// True inside a record tab drawn over a custom view (components/ViewRecordTabs.tsx).
// The tab's box is clipped to what the view shows, and a clipped box also cuts
// off position: fixed, so dialogs and panels opened in it are drawn on <body>.
export const DialogsOnBody = createContext(false);
