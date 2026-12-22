/**
 * #5155: the pattern language a path parameter's declaration may use.
 *
 * The value comes from an unpaid caller, so the matcher must not backtrack: a
 * backtracking engine turns a hostile value into exponential work before the
 * buyer is asked to pay. This module compiles a small regular-expression
 * subset to a Thompson NFA and simulates it as a set of states, so matching is
 * O(len(value) × states) — linear in the value for a fixed pattern, whatever
 * the pattern. `states` is bounded by `MAX_PATTERN_STATES` at load.
 *
 * Supported: literal characters, `.` (one code point), `[...]` classes with
 * ranges and `^` negation, `\d \D \w \W \s \S`, `\` escaping any character,
 * `*`, `+`, `?`, `{n}`, `{n,m}`, `{n,}`, `(...)` groups and `|` alternation.
 * The whole value must match, so there are no anchors.
 *
 * Refused at load: `^` and `$`, backreferences, lookaround and any other `(?`
 * group, an unbalanced bracket, a quantifier with nothing before it, a
 * quantifier after a quantifier, `\d`-style classes inside `[...]`, and a
 * pattern that compiles to more than `MAX_PATTERN_STATES` states. The state
 * count is checked as each instruction is pushed, so a nested repetition is
 * refused before it expands; a pattern that expands to more nodes than the
 * work budget is refused too, so an all-empty expansion cannot spin either.
 */

/** The largest NFA a pattern may compile to; bounds the work per value. */
export const MAX_PATTERN_STATES = 1000
/** The largest repetition count `{n}`, `{n,m}` or `{n,}` may name. */
export const MAX_PATTERN_REPEAT = 1000
/**
 * The most compile steps a pattern may take: one per instruction pushed and one
 * per empty node visited. `MAX_PATTERN_STATES` alone bounds the result, not the
 * work — a nested repetition such as `((a{1000}){1000}){1000}` multiplies the
 * expansion before the result is known, and an all-empty expansion such as
 * `((){1000}){1000}` visits a million nodes while pushing none. This bounds
 * both, so a pattern the language does not support is refused at load instead
 * of exhausting the heap or the event loop.
 */
const MAX_PATTERN_WORK = MAX_PATTERN_STATES * 4

/** A pattern the language does not support, or one that is malformed. */
export class PathPatternError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PathPatternError'
  }
}

/** A compiled pattern: `test` is the whole-value match, with no backtracking. */
export interface CompiledPathPattern {
  /** The pattern as the products file wrote it. */
  readonly source: string
  /** Whether the whole value matches. Linear in the value's length. */
  test(value: string): boolean
}

type CharTest = (ch: string) => boolean

type Node =
  | { kind: 'char'; test: CharTest }
  | { kind: 'seq'; parts: Node[] }
  | { kind: 'alt'; options: Node[] }
  | { kind: 'star'; body: Node }
  | { kind: 'plus'; body: Node }
  | { kind: 'opt'; body: Node }
  | { kind: 'empty' }

const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9'
const isWord = (ch: string): boolean => isDigit(ch) || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'
const isSpace = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v'

/** The parser: a recursive descent over the supported subset, refusing the rest. */
class Parser {
  private readonly chars: string[]
  private index = 0

  constructor(source: string) {
    this.chars = Array.from(source)
  }

  parse(): Node {
    const node = this.alternation()
    if (this.index < this.chars.length) {
      throw new PathPatternError(`unexpected "${this.chars[this.index]}" at position ${this.index + 1}`)
    }
    return node
  }

  private peek(): string | undefined {
    return this.chars[this.index]
  }

  private next(): string {
    const ch = this.chars[this.index]
    if (ch === undefined) throw new PathPatternError('the pattern ends too early')
    this.index++
    return ch
  }

  private alternation(): Node {
    const options = [this.sequence()]
    while (this.peek() === '|') {
      this.index++
      options.push(this.sequence())
    }
    return options.length === 1 ? options[0]! : { kind: 'alt', options }
  }

  private sequence(): Node {
    const parts: Node[] = []
    while (this.index < this.chars.length && this.peek() !== '|' && this.peek() !== ')') {
      parts.push(this.repetition())
    }
    if (parts.length === 0) return { kind: 'empty' }
    return parts.length === 1 ? parts[0]! : { kind: 'seq', parts }
  }

  private repetition(): Node {
    const node = this.atom()
    const ch = this.peek()
    if (ch === '*') {
      this.index++
      this.refuseSecondQuantifier()
      return { kind: 'star', body: node }
    }
    if (ch === '+') {
      this.index++
      this.refuseSecondQuantifier()
      return { kind: 'plus', body: node }
    }
    if (ch === '?') {
      this.index++
      this.refuseSecondQuantifier()
      return { kind: 'opt', body: node }
    }
    if (ch === '{') return this.repeat(node)
    return node
  }

  private refuseSecondQuantifier(): void {
    const ch = this.peek()
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      throw new PathPatternError(`a quantifier follows another quantifier at position ${this.index + 1}`)
    }
  }

  private repeat(node: Node): Node {
    const start = this.index
    this.index++ // '{'
    const min = this.number()
    let max = min
    if (this.peek() === ',') {
      this.index++
      max = this.peek() === '}' ? Number.POSITIVE_INFINITY : this.number()
    }
    if (this.peek() !== '}') {
      throw new PathPatternError(`a repetition must be {n}, {n,m} or {n,} (position ${start + 1})`)
    }
    this.index++
    if (max < min) throw new PathPatternError(`a repetition {${min},${max}} ends before it starts`)
    if (min > MAX_PATTERN_REPEAT || (max !== Number.POSITIVE_INFINITY && max > MAX_PATTERN_REPEAT)) {
      throw new PathPatternError(`a repetition may not exceed ${MAX_PATTERN_REPEAT}`)
    }
    const parts: Node[] = []
    for (let i = 0; i < min; i++) parts.push(node)
    if (max === Number.POSITIVE_INFINITY) parts.push({ kind: 'star', body: node })
    else for (let i = min; i < max; i++) parts.push({ kind: 'opt', body: node })
    return parts.length === 1 ? parts[0]! : { kind: 'seq', parts }
  }

  private number(): number {
    const start = this.index
    while (this.peek() !== undefined && isDigit(this.peek()!)) this.index++
    if (this.index === start) throw new PathPatternError(`a repetition needs a number at position ${start + 1}`)
    const value = Number(this.chars.slice(start, this.index).join(''))
    if (!Number.isSafeInteger(value)) throw new PathPatternError('a repetition number is too large')
    return value
  }

  private atom(): Node {
    const ch = this.next()
    if (ch === '(') {
      if (this.peek() === '?') {
        throw new PathPatternError('groups with a "(?" prefix (lookaround, named groups) are not supported')
      }
      const node = this.alternation()
      if (this.peek() !== ')') throw new PathPatternError('a group is not closed')
      this.index++
      return node
    }
    if (ch === ')') throw new PathPatternError(`unexpected ")" at position ${this.index}`)
    if (ch === '[') return this.characterClass()
    if (ch === '.') return { kind: 'char', test: () => true }
    if (ch === '\\') return this.escape()
    if (ch === '^' || ch === '$') {
      throw new PathPatternError(`"${ch}" is not supported: the whole value must match, so anchors are not needed`)
    }
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      throw new PathPatternError(`a quantifier "${ch}" has nothing before it at position ${this.index}`)
    }
    if (ch === '}' || ch === ']') throw new PathPatternError(`unexpected "${ch}" at position ${this.index}`)
    return { kind: 'char', test: (value) => value === ch }
  }

  private escape(): Node {
    const ch = this.next()
    switch (ch) {
      case 'd':
        return { kind: 'char', test: isDigit }
      case 'D':
        return { kind: 'char', test: (value) => !isDigit(value) }
      case 'w':
        return { kind: 'char', test: isWord }
      case 'W':
        return { kind: 'char', test: (value) => !isWord(value) }
      case 's':
        return { kind: 'char', test: isSpace }
      case 'S':
        return { kind: 'char', test: (value) => !isSpace(value) }
      default:
        if (ch >= '1' && ch <= '9') throw new PathPatternError('backreferences are not supported')
        return { kind: 'char', test: (value) => value === ch }
    }
  }

  private characterClass(): Node {
    let negate = false
    if (this.peek() === '^') {
      negate = true
      this.index++
    }
    const tests: CharTest[] = []
    let first = true
    for (;;) {
      const ch = this.peek()
      if (ch === undefined) throw new PathPatternError('a character class is not closed')
      if (ch === ']' && !first) {
        this.index++
        break
      }
      first = false
      const low = this.classChar()
      const after = this.peek()
      if (after === '-' && this.chars[this.index + 1] !== undefined && this.chars[this.index + 1] !== ']') {
        this.index++
        const high = this.classChar()
        if (high < low) throw new PathPatternError(`a character range "${low}-${high}" ends before it starts`)
        tests.push((value) => value >= low && value <= high)
      } else {
        tests.push((value) => value === low)
      }
    }
    if (tests.length === 0) throw new PathPatternError('a character class is empty')
    const test = (value: string): boolean => tests.some((one) => one(value))
    return { kind: 'char', test: negate ? (value) => !test(value) : test }
  }

  private classChar(): string {
    const ch = this.next()
    if (ch !== '\\') return ch
    const escaped = this.next()
    if (escaped === 'd' || escaped === 'D' || escaped === 'w' || escaped === 'W' || escaped === 's' || escaped === 'S') {
      throw new PathPatternError(`"\\${escaped}" is not supported inside a character class: write the range, such as [0-9]`)
    }
    return escaped
  }
}

type Instruction =
  | { op: 'char'; test: CharTest; next: number }
  | { op: 'split'; out: number; out2: number }
  | { op: 'match' }

/** The compile budget: instructions pushed plus nodes visited. */
interface CompileBudget {
  work: number
}

/** Spend one compile step, refusing a pattern that expands past the budget. */
function spend(budget: CompileBudget): void {
  budget.work++
  if (budget.work > MAX_PATTERN_WORK) {
    throw new PathPatternError(
      `the pattern expands to more than ${MAX_PATTERN_WORK} nodes; the limit is ${MAX_PATTERN_STATES} states`,
    )
  }
}

/** Push one instruction, refusing a pattern that compiles past the state limit. */
function push(program: Instruction[], instruction: Instruction): number {
  if (program.length >= MAX_PATTERN_STATES) {
    throw new PathPatternError(
      `the pattern compiles to more than ${MAX_PATTERN_STATES} states; the limit is ${MAX_PATTERN_STATES}`,
    )
  }
  program.push(instruction)
  return program.length - 1
}

/** Compile one node so that it continues at `next`; returns the entry state. */
function compileNode(node: Node, next: number, program: Instruction[], budget: CompileBudget): number {
  spend(budget)
  switch (node.kind) {
    case 'empty':
      return next
    case 'char':
      return push(program, { op: 'char', test: node.test, next })
    case 'seq': {
      let entry = next
      for (let index = node.parts.length - 1; index >= 0; index--) {
        entry = compileNode(node.parts[index]!, entry, program, budget)
      }
      return entry
    }
    case 'alt': {
      let entry = compileNode(node.options[node.options.length - 1]!, next, program, budget)
      for (let index = node.options.length - 2; index >= 0; index--) {
        const out = compileNode(node.options[index]!, next, program, budget)
        entry = push(program, { op: 'split', out, out2: entry })
      }
      return entry
    }
    case 'star': {
      const split = push(program, { op: 'split', out: -1, out2: next })
      const body = compileNode(node.body, split, program, budget)
      program[split] = { op: 'split', out: body, out2: next }
      return split
    }
    case 'plus': {
      const split = push(program, { op: 'split', out: -1, out2: next })
      const body = compileNode(node.body, split, program, budget)
      program[split] = { op: 'split', out: body, out2: next }
      return body
    }
    case 'opt': {
      const body = compileNode(node.body, next, program, budget)
      return push(program, { op: 'split', out: body, out2: next })
    }
  }
}

/** The epsilon closure of `seeds`: every state reachable without consuming a character. */
function closure(program: readonly Instruction[], seeds: readonly number[], visited: Uint8Array): number[] {
  visited.fill(0)
  const out: number[] = []
  const stack = [...seeds]
  while (stack.length > 0) {
    const pc = stack.pop()!
    if (visited[pc] === 1) continue
    visited[pc] = 1
    const instruction = program[pc]!
    if (instruction.op === 'split') {
      stack.push(instruction.out, instruction.out2)
      continue
    }
    out.push(pc)
  }
  return out
}

/**
 * Compile a pattern, or throw `PathPatternError` naming what the language does
 * not support. The result matches the whole value, one code point at a time,
 * with no backtracking.
 */
export function compilePathPattern(source: string): CompiledPathPattern {
  if (source === '') {
    throw new PathPatternError('the pattern is empty: a path segment is never empty, so it could never match')
  }
  const ast = new Parser(source).parse()
  const program: Instruction[] = []
  const match = program.length
  program.push({ op: 'match' })
  const start = compileNode(ast, match, program, { work: 0 })
  const visited = new Uint8Array(program.length)
  return {
    source,
    test(value: string): boolean {
      let current = closure(program, [start], visited)
      for (const ch of value) {
        if (current.length === 0) return false
        const seeds: number[] = []
        for (const pc of current) {
          const instruction = program[pc]!
          if (instruction.op === 'char' && instruction.test(ch)) seeds.push(instruction.next)
        }
        current = closure(program, seeds, visited)
      }
      return current.some((pc) => program[pc]!.op === 'match')
    },
  }
}
