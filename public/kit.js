// Layout pieces for the desktop app.
import { html, Icon, useState, useEffect, useMemo, cls, go, n } from '/shared/lib.js';
import { A, Empty, filterList } from '/shared/ui.js';

export const Page = ({ over, title, text, actions, children, back, tabs }) => html`<main class="page">
  <header class="page-head"><div>${back && html`<${A} to=${back[1]} class="back"><${Icon} n="chevron-left" s=${15} />${back[0]}</${A}>`}${over && html`<p class="over">${over}</p>`}<h1>${title}</h1>${text && html`<p class="sub">${text}</p>`}</div>${actions && html`<div class="row acts">${actions}</div>`}</header>${tabs}${children}</main>`;
export const Tabs = ({ items, at }) => html`<nav class="tabs" aria-label="Sections">${items.filter(Boolean).map(([to, label, count]) => html`<${A} to=${to} class=${at === to ? 'on' : ''} aria-current=${at === to ? 'page' : null}>${label}${count ? html`<em>${count}</em>` : null}</${A}>`)}</nav>`;
export const Section = ({ title, actions, children, class: c }) => html`<section class=${cls('section', c)}>${(title || actions) && html`<header><h2>${title}</h2>${actions && html`<div class="row">${actions}</div>`}</header>`}${children}</section>`;
export const Facts = ({ items }) => html`<dl class="facts">${items.filter(x => x && x[1] !== null && x[1] !== undefined && x[1] !== '').map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
export const Search = ({ value, set, placeholder = 'Search', label }) => html`<label class="search"><${Icon} n="search" s=${17} /><input type="search" aria-label=${label || placeholder} placeholder=${placeholder} value=${value} onInput=${e => set(e.target.value)} /></label>`;

// cols: {key, label, cell, num, sort, width}. Rows open on click and with Enter.
export function Table({ rows, cols, to, onRow, empty, initial, page = 60, label }) {
  const [sort, setSort] = useState(initial || null), [max, setMax] = useState(page);
  useEffect(() => setMax(page), [rows.length]);
  const list = useMemo(() => {
    if (!sort) return rows;
    const c = cols.find(x => x.key === sort[0]), f = c?.sort || (r => r[sort[0]]);
    return [...rows].sort((a, b) => { const x = f(a), y = f(b); if (x === y) return 0; if (x === null || x === undefined || x === '') return 1; if (y === null || y === undefined || y === '') return -1; return (typeof x === 'string' ? x.localeCompare(y, 'en', { numeric: true, sensitivity: 'base' }) : x - y) * sort[1]; });
  }, [rows, sort]);
  if (!rows.length) return empty || html`<${Empty} title="Nothing here yet" />`;
  const open = r => to ? go(to(r)) : onRow?.(r);
  return html`<div class="table"><table aria-label=${label}><thead><tr>${cols.map(c => html`<th class=${c.num ? 'num' : ''} style=${c.width ? { width: c.width } : null} aria-sort=${sort?.[0] === c.key ? (sort[1] > 0 ? 'ascending' : 'descending') : null}>${c.label && !c.fixed ? html`<button type="button" onClick=${() => setSort(s => s?.[0] === c.key ? [c.key, -s[1]] : [c.key, 1])}>${c.label}${sort?.[0] === c.key ? html`<${Icon} n="chevron-down" s=${13} />` : ''}</button>` : c.label || html`<span class="sr">Actions</span>`}</th>`)}</tr></thead>
    <tbody>${list.slice(0, max).map(r => html`<tr key=${r.id} class=${to || onRow ? 'go' : ''} tabindex=${to || onRow ? 0 : null} onKeyDown=${e => e.key === 'Enter' && e.target === e.currentTarget && open(r)} onClick=${e => { if (!e.target.closest('button,a,input,label,dialog')) open(r); }}>${cols.map(c => html`<td class=${c.num ? 'num' : ''}>${c.cell ? c.cell(r) : r[c.key]}</td>`)}</tr>`)}</tbody></table>
    ${list.length > max && html`<button type="button" class="more" onClick=${() => setMax(m => m + 200)}>Show more (${n(list.length - max)} left)</button>`}</div>`;
}
export { filterList };
