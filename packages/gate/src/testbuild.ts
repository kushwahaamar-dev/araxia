declare const __ARAXIA_TEST_BUILD__: boolean | undefined;

/**
 * True only in dist/araxia-test.mjs, the copy the tests drive. A person's araxia ignores the environment
 * variables that turn the terminal rule and the recorded-band rule off, because an agent sets its own environment.
 */
export const TEST_BUILD: boolean = typeof __ARAXIA_TEST_BUILD__ !== "undefined" && __ARAXIA_TEST_BUILD__;
