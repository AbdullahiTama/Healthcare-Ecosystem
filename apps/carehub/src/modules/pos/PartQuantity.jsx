import { useEffect, useState } from 'react'
import { qtyProblem, toBase } from '../../lib/productUnits'

// The quantity of a cart line whose unit is sold in parts (2.5 kg). What is typed stays while it is typed ("0." on the way
// to 0.5); the line follows as soon as it is a quantity the unit can have. Leaving the box with anything else says why and
// puts the line's own quantity back; so does a quantity above the stock.
export default function PartQuantity({ value, unit, onCommit, onProblem, ...input }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText((t) => (Number(t) === value ? t : String(value))) }, [value])
  const change = (v) => {
    setText(v)
    if (toBase(v, unit) > 0 && Number(v) !== value) onCommit(Number(v))
  }
  const leave = () => {
    if (Number(text) > 0 && !(toBase(text, unit) > 0)) onProblem(qtyProblem(text, unit))
    setText(String(value))
  }
  return <input type='number' inputMode='decimal' min='0' step='any' value={text} onChange={(e) => change(e.target.value)} onBlur={leave} {...input} />
}
