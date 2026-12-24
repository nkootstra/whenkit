export type { Occurrence, Window } from "./read.js"

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

// Every word must appear, in any order. Accents and capitals do not matter.
export function matcher(search: string) {
  const words = fold(search).split(/\s+/).filter(Boolean)
  return (fields: readonly (string | null | undefined)[]) => {
    const text = fold(fields.filter(Boolean).join("\n"))
    return words.every((word) => text.includes(word))
  }
}
