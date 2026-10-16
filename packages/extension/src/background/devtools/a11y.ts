/** Compaction of CDP `Accessibility.getFullAXTree` into a small tree / text outline (pure). */

interface AXValue {
  type?: string;
  value?: unknown;
}

export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  properties?: { name: string; value: AXValue }[];
  childIds?: string[];
  parentId?: string;
}

export interface A11yNode {
  role: string;
  name: string;
  value?: string;
  states: string[];
  children: A11yNode[];
}

/** Roles that only structure the tree; dropped (children hoisted) when they carry no name. */
const STRUCTURAL = new Set([
  'generic',
  'none',
  'presentation',
  'InlineTextBox',
  'LineBreak',
  'paragraph',
  'section',
  'div',
  'Section',
]);
const BOOLEAN_STATES = new Set([
  'focused',
  'disabled',
  'required',
  'readonly',
  'selected',
  'modal',
  'multiselectable',
  'editable',
  'invalid',
]);

function statesOf(node: AXNode): string[] {
  const states: string[] = [];
  for (const p of node.properties ?? []) {
    const v = p.value.value;
    if (p.name === 'checked' || p.name === 'pressed') {
      if (v === 'true' || v === true) states.push(p.name);
      else if (v === 'mixed') states.push('mixed');
    } else if (p.name === 'expanded') states.push(v === true || v === 'true' ? 'expanded' : 'collapsed');
    else if (p.name === 'level') states.push(`level=${String(v)}`);
    else if (BOOLEAN_STATES.has(p.name) && (v === true || v === 'true')) states.push(p.name);
  }
  return states;
}

const text = (v: AXValue | undefined): string =>
  v?.value === undefined || v.value === null ? '' : String(v.value).replace(/\s+/g, ' ').trim();

export interface CompactOptions {
  interestingOnly: boolean;
  maxDepth?: number;
}

/** Builds the compact tree. Ignored nodes always vanish; with interestingOnly, nameless structure too. */
export function compactAxTree(nodes: readonly AXNode[], options: CompactOptions): A11yNode[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const roots = nodes.filter((n) => !n.parentId || !byId.has(n.parentId));
  const build = (node: AXNode, depth: number, parentName: string): A11yNode[] => {
    const role = text(node.role) || 'unknown';
    const name = text(node.name);
    /** `childDepth`: output depth of the children (kept nodes add a level, dropped ones do not). */
    const children = (childDepth: number): A11yNode[] => {
      const out: A11yNode[] = [];
      for (const id of node.childIds ?? []) {
        const child = byId.get(id);
        if (child) out.push(...build(child, childDepth, name || parentName));
      }
      return out;
    };
    const drop =
      node.ignored ||
      role === 'InlineTextBox' ||
      (options.interestingOnly &&
        ((STRUCTURAL.has(role) && !name) || (role === 'StaticText' && (!name || parentName.includes(name)))));
    if (drop) return children(depth);
    if (options.maxDepth !== undefined && depth >= options.maxDepth - 1) {
      return [{ role, name, states: statesOf(node), children: [] }];
    }
    const result: A11yNode = {
      role: role === 'StaticText' ? 'text' : role,
      name,
      states: statesOf(node),
      children: children(depth + 1),
    };
    const value = text(node.value);
    if (value) result.value = value;
    return [result];
  };
  const out: A11yNode[] = [];
  for (const root of roots) out.push(...build(root, 0, ''));
  return out;
}

/** Indented outline: `- button "Save" focused`. */
export function formatAxTree(nodes: readonly A11yNode[], indent = 0): string {
  const lines: string[] = [];
  for (const node of nodes) {
    let line = `${'  '.repeat(indent)}- ${node.role}`;
    if (node.name) line += ` ${JSON.stringify(node.name)}`;
    if (node.value) line += ` value=${JSON.stringify(node.value)}`;
    if (node.states.length > 0) line += ` ${node.states.join(' ')}`;
    lines.push(line);
    if (node.children.length > 0) lines.push(formatAxTree(node.children, indent + 1));
  }
  return lines.join('\n');
}
