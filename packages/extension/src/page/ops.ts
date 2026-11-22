import * as actions from './actions.js';
import { mapPage } from './map.js';
import type { AgentOps } from './protocol.js';
import * as read from './read.js';
import type { RefStore } from './refs.js';
import * as storage from './storage.js';

/** The agent's operation table: binds every {@link AgentOps} member to the document's ref store. */
export function createOps(refs: RefStore): AgentOps {
  return {
    map: (a) => mapPage(a, refs),
    text: (a) => read.readText(refs, a),
    html: (a) => read.readHtml(refs, a),
    markdown: (a) => read.readMarkdown(refs, a),
    links: (a) => read.readLinks(refs, a),
    forms: () => read.readForms(refs),
    find: (a) => read.findText(refs, a),
    query: (a) => read.querySelectorData(refs, a),
    info: () => read.pageInfo(),
    elementInfo: (a) => read.elementInfo(refs, a.locator),

    probe: (a) => actions.probe(refs, a),
    waitState: (a) => actions.waitState(refs, a.locator, a.state),
    hasText: (a) => actions.hasText(a.text),

    click: (a) => actions.syntheticClick(refs, a),
    hover: (a) => actions.syntheticHover(refs, a.ref),
    focus: (a) => actions.focus(refs, a.ref),
    focused: (a) => actions.focused(refs, a.ref),
    selectAll: (a) => actions.selectAll(refs, a.ref),
    value: (a) => actions.fieldValue(refs, a.ref),
    fill: (a) => actions.fill(refs, a.ref, a.value),
    select: (a) => actions.selectValues(refs, a.ref, a.values),
    checkState: (a) => actions.checkState(refs, a.ref),
    scrollIntoView: (a) => actions.scrollIntoView(refs, a.ref),
    scroll: (a) => actions.scroll(refs, a),
    type: (a) => actions.type(a.steps),
    dragHtml5: (a) => actions.syntheticDragHtml5(refs, a.from, a.to),
    dragMouse: (a) => actions.syntheticDragMouse(refs, a.from, a.to),
    mark: (a) => actions.mark(refs, a.ref, a.attr, a.nonce),
    unmark: (a) => actions.unmark(refs, a.ref, a.attr),
    setFiles: (a) => actions.setFiles(refs, a.ref, a.files),

    storageGet: (a) => storage.storageGet(a.area, a.key),
    storageSet: (a) => storage.storageSet(a.area, a.key, a.value),
    storageClear: (a) => storage.storageClear(a.area, a.key),
  };
}
