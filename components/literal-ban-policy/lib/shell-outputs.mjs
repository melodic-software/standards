import { toDescriptor } from "./shell-syntax.mjs";

const STANDARD_OUTPUT = "1";
const STANDARD_ERROR = "2";
const STANDARD_PATHS = new Map([
  ["/dev/stdout", STANDARD_OUTPUT],
  ["/dev/stderr", STANDARD_ERROR],
]);
const DESCRIPTOR_PATH_RE = /^(?:\/dev|\/proc\/self)\/fd\/(?<source>\d+)$/u;
const COPIED_DESCRIPTOR_RE = /^(?<source>\d*)(?<closes>-?)$/u;
const TRACKED_DESCRIPTOR_RE = /^\d$/u;

/** How a descriptor reaches a pipe: beside the next stage, in another form, or as it was written. */
export const ROUTES = { beside: "beside", changed: "changed", forwarded: "forwarded" };
export const PIPE_OUTPUTS = new Map([[STANDARD_OUTPUT, ROUTES.forwarded]]);
export const findOutputRoute = (outputs) => outputs.get(STANDARD_OUTPUT);

export function toEarlierStage(outputs) {
  const besides = [...outputs.keys()].map((descriptor) => [descriptor, ROUTES.beside]);
  return new Map([...besides, ...PIPE_OUTPUTS]);
}

const findDescriptorPath = (text) =>
  STANDARD_PATHS.get(text) ?? DESCRIPTOR_PATH_RE.exec(text)?.groups.source;

function redirect(outputs, { descriptor, operator, target }, processRoute) {
  const copied = operator.endsWith("&")
    ? COPIED_DESCRIPTOR_RE.exec(target.text)?.groups
    : undefined;
  const source = toDescriptor(copied?.source ?? findDescriptorPath(target.text) ?? "");
  const route = outputs.get(source) ?? processRoute;
  if (copied?.closes) outputs.delete(source);
  const isFile = operator.startsWith("&") || (operator === ">&" && !copied);
  const isErrorToo = isFile && descriptor === STANDARD_OUTPUT;
  for (const changed of isErrorToo ? [descriptor, STANDARD_ERROR] : [descriptor]) {
    if (route === undefined) outputs.delete(changed);
    else if (TRACKED_DESCRIPTOR_RE.test(changed)) outputs.set(changed, route);
  }
}

export function redirectOutputs(outputs, redirects, readProcessRoute) {
  if (redirects.length === 0) return outputs;
  const redirected = new Map(outputs);
  for (const change of redirects) {
    redirect(redirected, change, readProcessRoute(change, new Map(redirected)));
  }
  return redirected;
}
