// date-holidays publishes its data subpath without a TypeScript declaration.
declare module 'date-holidays/data' {
  export const data: {
    readonly holidays?: Readonly<Record<string, { readonly zones?: readonly string[] }>>;
  };
}
