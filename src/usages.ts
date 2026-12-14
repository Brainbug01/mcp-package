/**
 * Where an ID is used: in the sources of scripts, aliases, scenes, rooms and functions, vis projects and the
 * settings of other objects. Only the text work is here; reading and writing is done by the server.
 */

/** Where `find_usages` and `replace_id` look for an ID. */
export const USAGE_SCOPES = ['scripts', 'aliases', 'scenes', 'enums', 'vis', 'objects'] as const;
export type UsageScope = (typeof USAGE_SCOPES)[number];

/** The scopes `replace_id` changes; an ID in the settings of other objects is only reported. */
export const REPLACE_SCOPES = ['scripts', 'aliases', 'scenes', 'enums', 'vis'] as const satisfies readonly UsageScope[];

/** A place where an ID is used */
export interface Usage {
    scope: UsageScope;
    /** The object, or the file of a vis project, e.g. "vis-2.0/main/vis-views.json" */
    id: string;
    /** Where in it: a line of a script, a member, a widget, a field */
    place: string;
    /** The IDs found there */
    found: string[];
    /** The line of the script around the ID */
    text?: string;
}

/** A character of an ID segment; an ID is not found as part of a longer one */
const ID_CHAR = '[\\p{L}\\p{N}_\\-]';
/** Characters that an ioBroker ID may not contain (FORBIDDEN_CHARS of js-controller) */
const FORBIDDEN_ID_CHARS = /[^._\-/ :!#$%&()+=@^{}|~\p{Ll}\p{Lu}\p{Nd}]/u;
/** Lines of a script longer than this are shortened around the ID */
const MAX_TEXT_LENGTH = 160;

/** What to search: the ID, and whether the IDs below it count as well */
export interface IdSearch {
    /** Finds the ID in a text; the group `child` holds the rest of an ID below it */
    find: RegExp;
    /** A part of the ID without wildcards: a text without it cannot contain the ID */
    literal: string;
    /** Whether an ID is the searched one (or one below it) as a whole */
    matchesId: (id: string) => boolean;
}

/**
 * A search for an ID in texts. "hue.0.light" is not found in "hue.0.lights" or "xhue.0.light", and with
 * `children` also "hue.0.light.state" is found. "*" in the ID stands for any characters of an ID.
 *
 * @param id the ID, wildcards "*" allowed
 * @param children whether the IDs below it are found too
 */
export function idSearch(id: string, children: boolean): IdSearch {
    const escaped = id.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, `(?:${ID_CHAR}|\\.)*`);
    const child = children ? `(?<child>(?:\\.${ID_CHAR}+)*)(?!${ID_CHAR})` : `(?<child>)(?!${ID_CHAR}|\\.${ID_CHAR})`;
    const whole = new RegExp(`^${escaped}${children ? `(?:\\.${ID_CHAR}+)*` : ''}$`, 'u');
    return {
        find: new RegExp(`(?<![\\p{L}\\p{N}_\\-.])${escaped}${child}`, 'gu'),
        literal: id.split('*').reduce((longest, part) => (part.length > longest.length ? part : longest), ''),
        matchesId: one => whole.test(one),
    };
}

/**
 * Throws if the text cannot be an ID: empty, with "*", or with a character that js-controller does not allow.
 *
 * @param id the text
 * @param name what it is, for the message
 */
export function assertValidId(id: string, name: string): void {
    if (!id || id.includes('*') || id.startsWith('.') || id.endsWith('.') || FORBIDDEN_ID_CHARS.test(id)) {
        throw new Error(`${name} "${id}" is not a valid ID (no "*", no forbidden characters, no "." at the ends)`);
    }
}

/**
 * The IDs found in a text, each once.
 *
 * @param text the text
 * @param search the search
 */
export function findIds(text: string, search: IdSearch): string[] {
    if (!text.includes(search.literal)) {
        return [];
    }
    const found = new Set<string>();
    for (const match of text.matchAll(search.find)) {
        found.add(match[0]);
    }
    return [...found];
}

/**
 * The text with the ID replaced; an ID below it keeps its rest ("hue.0.light.state" -> "<newId>.state").
 *
 * @param text the text
 * @param search the search
 * @param newId the new ID
 */
export function replaceIds(text: string, search: IdSearch, newId: string): { text: string; count: number } {
    if (!text.includes(search.literal)) {
        return { text, count: 0 };
    }
    let count = 0;
    const replaced = text.replace(search.find, (...args: unknown[]) => {
        count++;
        const groups = args[args.length - 1] as { child?: string };
        return `${newId}${groups.child || ''}`;
    });
    return { text: replaced, count };
}

/**
 * The line, or for a long line the part around the first ID found in it.
 *
 * @param line the line
 * @param search the search
 */
function snippet(line: string, search: IdSearch): string {
    const trimmed = line.trim();
    if (trimmed.length <= MAX_TEXT_LENGTH) {
        return trimmed;
    }
    search.find.lastIndex = 0;
    const match = search.find.exec(line);
    search.find.lastIndex = 0;
    const at = match?.index ?? 0;
    const start = Math.max(0, at - 60);
    const end = Math.min(line.length, at + (match?.[0].length ?? 0) + 60);
    return `${start > 0 ? '…' : ''}${line.slice(start, end).trim()}${end < line.length ? '…' : ''}`;
}

/** The last line of a script source that carries its blocks, rules or diagram ("//..."), or -1 */
function blocksLine(lines: string[]): number {
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (line) {
            return line.startsWith('//') ? i : -1;
        }
    }
    return -1;
}

/** The XML of the blocks of a Blockly script, from its last line ("//" + base64 of the URI-encoded XML) */
function decodeBlocks(line: string): { xml: string; encoded: boolean } | null {
    const data = line.trim().substring(2);
    if (data.startsWith('<xml')) {
        return { xml: data, encoded: false };
    }
    try {
        return { xml: decodeURIComponent(Buffer.from(data, 'base64').toString('latin1')), encoded: true };
    } catch {
        return null;
    }
}

/** The last line of a Blockly script for the given XML of its blocks, as the editor writes it */
function encodeBlocks(xml: string, encoded: boolean): string {
    return `//${encoded ? Buffer.from(encodeURIComponent(xml), 'latin1').toString('base64') : xml}`;
}

/**
 * Where a script uses the ID: each line of its code, and the blocks of a Blockly script, the rules of a Rules
 * script and the diagram of a function block diagram, which they keep in their last line.
 *
 * @param id the ID of the script
 * @param source its source
 * @param engineType its language
 * @param search the search
 */
export function scriptUsages(id: string, source: string, engineType: string, search: IdSearch): Usage[] {
    const usages: Usage[] = [];
    const lines = source.split('\n');
    const special = engineType === 'Blockly' || engineType === 'Rules' || engineType === 'FBD' ? blocksLine(lines) : -1;
    lines.forEach((line, index) => {
        if (index === special) {
            const decoded = engineType === 'Blockly' ? decodeBlocks(line) : null;
            const found = findIds(decoded ? decoded.xml : line, search);
            if (found.length) {
                const place = engineType === 'Blockly' ? 'blocks' : engineType === 'Rules' ? 'rules' : 'diagram';
                usages.push({ scope: 'scripts', id, place, found });
            }
            return;
        }
        const found = findIds(line, search);
        if (found.length) {
            usages.push({ scope: 'scripts', id, place: `line ${index + 1}`, found, text: snippet(line, search) });
        }
    });
    return usages;
}

/**
 * The source of a script with the ID replaced, in the blocks of a Blockly script too.
 *
 * @param source the source
 * @param engineType its language
 * @param search the search
 * @param newId the new ID
 */
export function replaceInScript(
    source: string,
    engineType: string,
    search: IdSearch,
    newId: string,
): { source: string; count: number } {
    const lines = source.split('\n');
    const blocks = engineType === 'Blockly' ? blocksLine(lines) : -1;
    let count = 0;
    const result = lines.map((line, index) => {
        if (index === blocks) {
            const decoded = decodeBlocks(line);
            if (!decoded) {
                throw new Error('cannot read the blocks of the Blockly script');
            }
            const replaced = replaceIds(decoded.xml, search, newId);
            count += replaced.count;
            return replaced.count ? encodeBlocks(replaced.text, decoded.encoded) : line;
        }
        const replaced = replaceIds(line, search, newId);
        count += replaced.count;
        return replaced.text;
    });
    return { source: result.join('\n'), count };
}

/** Whether the object is a scene of the scenes adapter */
export function isScene(obj: ioBroker.Object): boolean {
    const engine = (obj.common as { engine?: unknown })?.engine;
    return obj.type === 'state' && typeof engine === 'string' && engine.startsWith('system.adapter.scene.');
}

/** The fields of a scene that hold IDs: its members and the triggers */
function sceneFields(obj: ioBroker.Object): { path: (string | number)[]; value: string }[] {
    const native = obj.native as {
        members?: { id?: unknown }[];
        onTrue?: { trigger?: { id?: unknown } };
        onFalse?: { trigger?: { id?: unknown } };
    };
    const fields: { path: (string | number)[]; value: string }[] = [];
    (Array.isArray(native?.members) ? native.members : []).forEach((member, index) => {
        if (typeof member?.id === 'string') {
            fields.push({ path: ['native', 'members', index, 'id'], value: member.id });
        }
    });
    for (const on of ['onTrue', 'onFalse'] as const) {
        const triggerId = native?.[on]?.trigger?.id;
        if (typeof triggerId === 'string') {
            fields.push({ path: ['native', on, 'trigger', 'id'], value: triggerId });
        }
    }
    return fields;
}

/** The fields of an alias that hold the IDs of its target: `common.alias.id`, or its `read` and `write` */
function aliasFields(obj: ioBroker.Object): { path: (string | number)[]; value: string }[] {
    const target = (obj.common as { alias?: { id?: unknown } })?.alias?.id;
    if (typeof target === 'string') {
        return [{ path: ['common', 'alias', 'id'], value: target }];
    }
    const fields: { path: (string | number)[]; value: string }[] = [];
    if (target && typeof target === 'object') {
        for (const direction of ['read', 'write'] as const) {
            const value = (target as Record<string, unknown>)[direction];
            if (typeof value === 'string') {
                fields.push({ path: ['common', 'alias', 'id', direction], value });
            }
        }
    }
    return fields;
}

/** "native.members[2].id" for ["native", "members", 2, "id"] */
function pathText(path: (string | number)[]): string {
    return path.map((part, index) => (typeof part === 'number' ? `[${part}]` : index ? `.${part}` : part)).join('');
}

/** Objects whose settings are not searched: their texts are not settings (adapter descriptions, repositories) */
function skipSettings(obj: ioBroker.Object): boolean {
    return (
        obj.type === 'script' ||
        obj.type === 'adapter' ||
        obj._id === 'system.repositories' ||
        obj._id.startsWith('_design/')
    );
}

/**
 * Where an object other than a script uses the ID: as target of an alias, member or trigger of a scene, member of
 * a room or function, and (scope `objects`) in any other text of its `common` or `native`, e.g. the settings of an
 * instance. The searched object itself and the objects below it are not searched for `objects`.
 *
 * @param obj the object
 * @param search the search
 * @param scopes the scopes to search
 */
export function objectUsages(obj: ioBroker.Object, search: IdSearch, scopes: ReadonlySet<UsageScope>): Usage[] {
    const usages: Usage[] = [];
    const handled = new Set<string>();
    const fields = (scope: UsageScope, list: { path: (string | number)[]; value: string }[]): void => {
        for (const field of list) {
            const place = pathText(field.path);
            handled.add(place);
            const found = scopes.has(scope) ? findIds(field.value, search) : [];
            if (found.length) {
                usages.push({ scope, id: obj._id, place, found });
            }
        }
    };
    fields('aliases', aliasFields(obj));
    if (isScene(obj)) {
        fields('scenes', sceneFields(obj));
    }
    const members = (obj.common as { members?: unknown })?.members;
    if (obj.type === 'enum' && Array.isArray(members)) {
        handled.add('common.members');
        const found = scopes.has('enums')
            ? members.filter((member): member is string => typeof member === 'string' && search.matchesId(member))
            : [];
        if (found.length) {
            usages.push({ scope: 'enums', id: obj._id, place: 'common.members', found });
        }
    }
    if (scopes.has('objects') && !skipSettings(obj) && !search.matchesId(obj._id)) {
        const walk = (value: unknown, path: (string | number)[]): void => {
            const place = pathText(path);
            if (handled.has(place)) {
                return;
            }
            if (typeof value === 'string') {
                const found = findIds(value, search);
                if (found.length) {
                    usages.push({ scope: 'objects', id: obj._id, place, found });
                }
            } else if (Array.isArray(value)) {
                value.forEach((item, index) => walk(item, [...path, index]));
            } else if (value && typeof value === 'object') {
                for (const [key, item] of Object.entries(value)) {
                    walk(item, [...path, key]);
                }
            }
        };
        walk(obj.common, ['common']);
        walk(obj.native, ['native']);
    }
    return usages;
}

/**
 * Replace the ID in an alias, scene or room/function, in place.
 *
 * @param obj the object, as read just before
 * @param scope what it is
 * @param search the search
 * @param newId the new ID
 * @returns how many IDs were replaced
 */
export function replaceInObject(obj: ioBroker.Object, scope: UsageScope, search: IdSearch, newId: string): number {
    let count = 0;
    const replaceFields = (list: { path: (string | number)[]; value: string }[]): void => {
        for (const field of list) {
            const replaced = replaceIds(field.value, search, newId);
            if (replaced.count) {
                count += replaced.count;
                let parent = obj as unknown as Record<string | number, any>;
                for (const part of field.path.slice(0, -1)) {
                    parent = parent[part];
                }
                parent[field.path[field.path.length - 1]] = replaced.text;
            }
        }
    };
    if (scope === 'aliases') {
        replaceFields(aliasFields(obj));
    } else if (scope === 'scenes' && isScene(obj)) {
        replaceFields(sceneFields(obj));
    } else if (scope === 'enums' && obj.type === 'enum') {
        const common = obj.common as { members?: unknown };
        if (Array.isArray(common.members)) {
            const members = common.members.map(member => {
                if (typeof member !== 'string' || !search.matchesId(member)) {
                    return member;
                }
                const replaced = replaceIds(member, search, newId);
                count += replaced.count;
                return replaced.text;
            });
            // the new ID may be a member already
            common.members = [...new Set(members)];
        }
    }
    return count;
}

/**
 * Where a vis or vis-2 project uses the ID: each text of its views, e.g. the object ID or a binding of a widget.
 *
 * @param file the file of the project, e.g. "vis-2.0/main/vis-views.json"
 * @param text its content
 * @param search the search
 */
export function visUsages(file: string, text: string, search: IdSearch): Usage[] {
    const usages: Usage[] = [];
    const walk = (value: unknown, path: string[]): void => {
        if (typeof value === 'string') {
            const found = findIds(value, search);
            if (found.length) {
                usages.push({ scope: 'vis', id: file, place: visPlace(path), found });
            }
        } else if (value && typeof value === 'object') {
            for (const [key, item] of Object.entries(value)) {
                walk(item, [...path, key]);
            }
        }
    };
    walk(JSON.parse(text), []);
    return usages;
}

/** 'view "Main", widget w00012, data.oid' for ["Main", "widgets", "w00012", "data", "oid"] */
function visPlace(path: string[]): string {
    if (path.length >= 3 && path[1] === 'widgets') {
        const rest = path.slice(3).join('.');
        return `view "${path[0]}", widget ${path[2]}${rest ? `, ${rest}` : ''}`;
    }
    return path.length > 1 ? `view "${path[0]}", ${path.slice(1).join('.')}` : path.join('.');
}

/**
 * The content of a vis project with the ID replaced. The text is changed as it is, so that the file keeps its
 * format, and must still be valid JSON afterwards.
 *
 * @param text the content
 * @param search the search
 * @param newId the new ID
 */
export function replaceInVis(text: string, search: IdSearch, newId: string): { text: string; count: number } {
    const replaced = replaceIds(text, search, newId);
    if (replaced.count) {
        JSON.parse(replaced.text);
    }
    return replaced;
}
