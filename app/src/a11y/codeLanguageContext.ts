import { createContext, useContext } from "react";
import type { CodeLanguage } from "./speakableCode";

/**
 * The active pack's code language (from its toolchain, `codeLanguageOf`), provided once by the app
 * so every read-only code block narrates with the right rules without threading a prop through the
 * reader, the practice bank and each lesson component. The default is null (plain code), never a
 * language: a block outside the provider must not be announced as Rust when it is not.
 */
export const CodeLanguageContext = createContext<CodeLanguage>(null);

/** The language a code block's caller passes to `SpeakableCode`. */
export function useCodeLanguage(): CodeLanguage {
  return useContext(CodeLanguageContext);
}
