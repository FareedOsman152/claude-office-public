// For the type check only (jsconfig.json): the globals the page gets from
// preload.js and from the two <script> files in renderer/index.html.
interface Window {
  office: import('./types.js').OfficeApi;
  OfficeWorkflows: typeof import('./workflows.js');
  OfficeShared: typeof import('./shared.js');
}

// Number.isInteger(x) is true only for a number: say so, so it narrows. The
// predicate names a marked number, not `number`: so `false` takes nothing
// away, and a number that is not an integer (1.5) stays a number instead of
// becoming `never`. The mark exists only in this type.
interface NumberConstructor {
  isInteger(number: unknown): number is number & { readonly __integer: true };
}

// clearTimeout(null) and clearInterval(null) do nothing, in the page and in
// Node: the code keeps "no timer" as null.
declare function clearTimeout(id: NodeJS.Timeout | number | string | null | undefined): void;
declare function clearInterval(id: NodeJS.Timeout | number | string | null | undefined): void;
