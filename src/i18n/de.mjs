// The German UI texts (the person is addressed as "du"). They live in
// de/<feature>.mjs, one file per feature, and are merged here. Every key has
// the same {placeholders} in en/<feature>.mjs; a test checks it.
import { loadTexts } from './merge.mjs';

export default await loadTexts(new URL('./de/', import.meta.url));
