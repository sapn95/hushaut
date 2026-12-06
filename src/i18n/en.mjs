// The English UI texts. They live in en/<feature>.mjs, one file per feature,
// and are merged here. Every key has the same {placeholders} in
// de/<feature>.mjs; a test checks it.
import { loadTexts } from './merge.mjs';

export default await loadTexts(new URL('./en/', import.meta.url));
