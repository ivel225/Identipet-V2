/**
 * `expo-constants`, for tests that have no bundler to ask.
 *
 * `src/api.ts` reads `Constants.expoConfig?.hostUri` to work out which machine
 * served the build — that is what makes the server address built in rather
 * than typed. Importing the real module here drags in `react-native`, whose
 * source is Flow and which the test runner cannot parse; the failure is a
 * parse error in a file no test mentions, which is a confusing way to learn
 * that a production module gained a native dependency.
 *
 * `hostUri` is undefined, so the tests exercise the fallback — which is the
 * branch they want anyway: none of them is about a laptop's address.
 */
export default { expoConfig: undefined } as {
  expoConfig?: { hostUri?: string };
};
