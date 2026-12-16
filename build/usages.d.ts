/**
 * Where an ID is used: in the sources of scripts, aliases, scenes, rooms and functions, vis projects and the
 * settings of other objects. Only the text work is here; reading and writing is done by the server.
 */
/** Where `find_usages` and `replace_id` look for an ID. */
export declare const USAGE_SCOPES: readonly ["scripts", "aliases", "scenes", "enums", "vis", "objects"];
export type UsageScope = (typeof USAGE_SCOPES)[number];
/** The scopes `replace_id` changes; an ID in the settings of other objects is only reported. */
export declare const REPLACE_SCOPES: readonly ["scripts", "aliases", "scenes", "enums", "vis"];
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
export declare function idSearch(id: string, children: boolean): IdSearch;
/**
 * Throws if the text cannot be an ID: empty, with "*", or with a character that js-controller does not allow.
 *
 * @param id the text
 * @param name what it is, for the message
 */
export declare function assertValidId(id: string, name: string): void;
/**
 * The IDs found in a text, each once.
 *
 * @param text the text
 * @param search the search
 */
export declare function findIds(text: string, search: IdSearch): string[];
/**
 * The text with the ID replaced; an ID below it keeps its rest ("hue.0.light.state" -> "<newId>.state").
 *
 * @param text the text
 * @param search the search
 * @param newId the new ID
 */
export declare function replaceIds(text: string, search: IdSearch, newId: string): {
    text: string;
    count: number;
};
/**
 * Where a script uses the ID: each line of its code, and the blocks of a Blockly script, the rules of a Rules
 * script and the diagram of a function block diagram, which they keep in their last line.
 *
 * @param id the ID of the script
 * @param source its source
 * @param engineType its language
 * @param search the search
 */
export declare function scriptUsages(id: string, source: string, engineType: string, search: IdSearch): Usage[];
/**
 * The source of a script with the ID replaced, in the blocks of a Blockly script too.
 *
 * @param source the source
 * @param engineType its language
 * @param search the search
 * @param newId the new ID
 */
export declare function replaceInScript(source: string, engineType: string, search: IdSearch, newId: string): {
    source: string;
    count: number;
};
/** Whether the object is a scene of the scenes adapter */
export declare function isScene(obj: ioBroker.Object): boolean;
/**
 * Where an object other than a script uses the ID: as target of an alias, member or trigger of a scene, member of
 * a room or function, and (scope `objects`) in any other text of its `common` or `native`, e.g. the settings of an
 * instance. The searched object itself and the objects below it are not searched for `objects`.
 *
 * @param obj the object
 * @param search the search
 * @param scopes the scopes to search
 */
export declare function objectUsages(obj: ioBroker.Object, search: IdSearch, scopes: ReadonlySet<UsageScope>): Usage[];
/**
 * Replace the ID in an alias, scene or room/function, in place.
 *
 * @param obj the object, as read just before
 * @param scope what it is
 * @param search the search
 * @param newId the new ID
 * @returns how many IDs were replaced
 */
export declare function replaceInObject(obj: ioBroker.Object, scope: UsageScope, search: IdSearch, newId: string): number;
/**
 * Where a vis or vis-2 project uses the ID: each text of its views, e.g. the object ID or a binding of a widget.
 *
 * @param file the file of the project, e.g. "vis-2.0/main/vis-views.json"
 * @param text its content
 * @param search the search
 */
export declare function visUsages(file: string, text: string, search: IdSearch): Usage[];
/**
 * The content of a vis project with the ID replaced. The text is changed as it is, so that the file keeps its
 * format, and must still be valid JSON afterwards.
 *
 * @param text the content
 * @param search the search
 * @param newId the new ID
 */
export declare function replaceInVis(text: string, search: IdSearch, newId: string): {
    text: string;
    count: number;
};
