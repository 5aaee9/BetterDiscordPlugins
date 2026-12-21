export const PLUGIN_CSS = `
.lat-outer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.lat-trans,
.lat-orig {
  grid-area: 1 / 1;
  min-width: 0;
}
.lat-orig {
  visibility: hidden;
}
[id^="chat-messages-"]:hover .lat-orig {
  visibility: visible;
}
[id^="chat-messages-"]:hover .lat-trans {
  visibility: hidden;
}
.lat-bilingual {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.lat-bilingual-trans {
  padding-left: 8px;
  border-left: 2px solid var(--bd-brand, #5865f2);
  color: var(--text-default);
  opacity: 0.92;
}
.lat-badge {
  font-size: 0.6875rem;
  color: var(--chat-text-muted, var(--text-muted));
  margin-left: 4px;
  user-select: none;
}
@keyframes lat-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
.lat-loading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 6px;
  font-size: 0.72rem;
  line-height: 1.2;
  color: var(--chat-text-muted, var(--text-muted));
  vertical-align: middle;
  user-select: none;
}
.lat-spinner {
  display: inline-block;
  width: 11px;
  height: 11px;
  box-sizing: border-box;
  border-radius: 50%;
  border: 1.5px solid var(--text-muted, rgba(255, 255, 255, 0.25));
  border-top-color: var(--bd-brand, #5865f2);
  animation: lat-spin 0.75s linear infinite;
  flex-shrink: 0;
}
.lat-error {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 6px;
  padding: 1px 6px;
  max-width: 100%;
  border-radius: 4px;
  border: 1px solid rgba(242, 63, 67, 0.35);
  background: rgba(242, 63, 67, 0.12);
  color: #f87171;
  font-size: 0.75rem;
  line-height: 1.4;
  vertical-align: middle;
}
.lat-error-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 340px;
}
.lat-retry-btn {
  padding: 0 6px;
  border-radius: 3px;
  border: 1px solid rgba(242, 63, 67, 0.45);
  background: rgba(242, 63, 67, 0.2);
  color: #fecaca;
  font-size: 0.7rem;
  font-weight: 600;
  line-height: 1.5;
  cursor: pointer;
  flex-shrink: 0;
  user-select: none;
  transition: background 0.15s ease;
}
.lat-retry-btn:hover {
  background: rgba(242, 63, 67, 0.35);
}
.lat-spinner-compact {
  width: 10px;
  height: 10px;
  margin-left: 5px;
  vertical-align: middle;
}
[data-lat-reply-hidden="1"] {
  display: none !important;
}
.lat-reply-portal-host {
  display: contents;
}
[data-lat-input-translating="1"] [class*="placeholder"] {
  opacity: 0 !important;
}
.lat-input-status {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
  color: var(--text-muted, #949ba4);
  font-size: 0.9375rem;
  line-height: 1.375rem;
  overflow: hidden;
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
}
.lat-input-status-label {
  color: var(--text-normal, #dbdee1);
  font-weight: 500;
  flex-shrink: 0;
}
.lat-input-status-preview {
  color: var(--text-muted, #949ba4);
  font-size: 0.85rem;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.lat-poll-root {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.lat-poll-root:empty {
  display: none;
}
.lat-poll-badge {
  font-size: 0.6875rem;
  color: var(--chat-text-muted, var(--text-muted));
  user-select: none;
}
.lat-poll-card {
  margin-top: 2px;
  padding: 6px 10px;
  border-radius: 4px;
  background: var(--background-mod-subtle);
  font-size: 0.875rem;
  line-height: 1.4;
  max-width: 520px;
}
.lat-poll-card-q {
  font-weight: 600;
  margin-bottom: 4px;
}
.lat-poll-card-answers {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lat-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--text-default);
}
.lat-panel :is(.bd-setting-note:empty, .bd-setting-divider) {
  display: none;
}
.lat-tabs {
  display: flex;
  gap: 6px;
  padding: 4px;
  background: var(--background-mod-subtle);
  border-radius: 6px;
  border: 1px solid var(--border-muted);
}
.lat-tab {
  flex: 1;
  padding: 7px 12px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.lat-tab:hover {
  color: var(--text-default);
  background: var(--interactive-background-hover);
}
.lat-tab[data-active="true"] {
  background: var(--bd-brand, #5865f2);
  color: var(--white, #fff);
}
.lat-card {
  background: var(--background-mod-muted);
  border: 1px solid var(--border-muted);
  border-radius: 8px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.lat-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.lat-section-title {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.lat-hint {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-muted);
}
.lat-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.lat-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.lat-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.lat-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.lat-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}
.lat-input,
.lat-select,
.lat-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 4px;
  border: 1px solid var(--border-muted);
  background: var(--background-mod-subtle);
  color: var(--text-default);
  font-size: 13px;
  font-family: inherit;
}
.lat-select {
  color-scheme: dark;
}
.lat-select option {
  background-color: var(--background-floating, #18191c);
  color: var(--text-default, #dbdee1);
}
.lat-field .bd-select {
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
}
.lat-textarea {
  min-height: 92px;
  resize: vertical;
  font-family: var(--font-code, monospace);
  line-height: 1.45;
}
.lat-input:focus,
.lat-select:focus,
.lat-textarea:focus {
  outline: 1px solid var(--bd-brand, #5865f2);
  border-color: var(--bd-brand, #5865f2);
}
.lat-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 4px;
  border: 1px solid var(--border-muted);
  background: var(--background-mod-subtle);
  color: var(--text-default);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 0.15s ease, background 0.15s ease;
}
.lat-btn:hover:not(:disabled) {
  background: var(--background-mod-strong);
}
.lat-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.lat-btn-primary {
  background: var(--bd-brand, #5865f2);
  border-color: transparent;
  color: var(--white, #fff);
}
.lat-btn-primary:hover:not(:disabled) {
  background: var(--bd-brand, #5865f2);
  filter: brightness(1.08);
}
.lat-btn-danger {
  color: #f87171;
  border-color: rgba(248, 113, 113, 0.35);
}
.lat-btn-danger:hover:not(:disabled) {
  background: rgba(248, 113, 113, 0.14);
}
.lat-provider-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-muted);
  background: var(--background-mod-subtle);
}
.lat-provider-item[data-active="true"] {
  border-color: var(--bd-brand, #5865f2);
}
.lat-provider-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.lat-provider-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong, var(--text-default));
  display: flex;
  align-items: center;
  gap: 6px;
}
.lat-provider-sub {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lat-pill-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 3px;
  background: var(--background-mod-strong);
  color: var(--text-default);
}
.lat-pill-active {
  background: var(--bd-brand, #5865f2);
  color: var(--white, #fff);
}
.lat-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-muted);
  background: var(--background-mod-subtle);
  color: var(--text-default);
  font-size: 12px;
  font-family: var(--font-code, monospace);
  cursor: pointer;
}
.lat-chip:hover {
  background: var(--background-mod-strong);
}
.lat-status-ok {
  font-size: 12px;
  color: #4ade80;
}
.lat-status-err {
  font-size: 12px;
  color: #f87171;
}
.lat-srv-list {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.lat-srv {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 4px;
}
.lat-srv:hover {
  background: var(--interactive-background-hover);
}
.lat-srv-name {
  flex: 1;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lat-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.lat-stat {
  background: var(--background-mod-subtle);
  border: 1px solid var(--border-muted);
  border-radius: 6px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.lat-stat-val {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-strong, var(--text-default));
}
.lat-stat-lbl {
  font-size: 11px;
  color: var(--text-muted);
}
`;
