// Test helpers for ConfirmDialog's typed confirmation (`confirmWord`, packages/design-system ConfirmDialog.jsx).
// Call them inside act().

// Sets a React-controlled input's value the way a person typing does (React listens for 'input').
export function typeInto(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

// The open dialog's "Type WORD to confirm" field, or null when the dialog asks for no word.
export function confirmWordInput(word) {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === `Type ${word} to confirm`)
  return label ? document.getElementById(label.htmlFor) : null
}

// Types the word into the open dialog so its confirm button turns on. Throws when the dialog asks for no such word,
// so a test cannot pass by typing into nothing.
export function typeConfirmWord(word) {
  const input = confirmWordInput(word)
  if (!input) throw new Error(`No "Type ${word} to confirm" field is open`)
  typeInto(input, word)
}
