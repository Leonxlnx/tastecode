/** An agent's name with its possessive: "Codex’s", and "ACP agents’" for a name that ends in s. */
export const possessive = (name: string) => (/s$/i.test(name) ? `${name}’` : `${name}’s`)
