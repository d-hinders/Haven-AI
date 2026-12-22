/**
 * #5155: the pattern language a path parameter's declaration may use. The value
 * comes from an unpaid caller, so the matcher must not backtrack: these tests
 * pin the supported subset, the refusals at load, and the linear-time claim.
 */
import { describe, expect, it } from 'vitest'
import { MAX_PATTERN_REPEAT, MAX_PATTERN_STATES, PathPatternError, compilePathPattern } from './path-pattern.js'

const matches = (pattern: string, value: string): boolean => compilePathPattern(pattern).test(value)

function refusal(pattern: string): string {
  try {
    compilePathPattern(pattern)
  } catch (err) {
    if (err instanceof PathPatternError) return err.message
    throw err
  }
  return ''
}

describe('the pattern language (#5155)', () => {
  it('matches the whole value, never a part of it', () => {
    expect(matches('abc', 'abc')).toBe(true)
    expect(matches('abc', 'xabc')).toBe(false)
    expect(matches('abc', 'abcx')).toBe(false)
    expect(matches('abc', '')).toBe(false)
  })

  it('supports literals, `.`, and escaped metacharacters', () => {
    expect(matches('a.c', 'abc')).toBe(true)
    expect(matches('a.c', 'a.c')).toBe(true)
    expect(matches('a.c', 'ac')).toBe(false)
    expect(matches('a\\.c', 'a.c')).toBe(true)
    expect(matches('a\\.c', 'abc')).toBe(false)
    expect(matches('\\*\\+\\?', '*+?')).toBe(true)
  })

  it('supports character classes with ranges and negation', () => {
    expect(matches('[abc]', 'b')).toBe(true)
    expect(matches('[abc]', 'd')).toBe(false)
    expect(matches('[a-z]', 'q')).toBe(true)
    expect(matches('[a-z]', 'Q')).toBe(false)
    expect(matches('[^0-9]', 'q')).toBe(true)
    expect(matches('[^0-9]', '7')).toBe(false)
    expect(matches('[0-9A-F]', 'C')).toBe(true)
    expect(matches('[\\]]', ']')).toBe(true)
  })

  it('supports the shorthand classes', () => {
    expect(matches('\\d\\d', '42')).toBe(true)
    expect(matches('\\d\\d', '4a')).toBe(false)
    expect(matches('\\w+', 'a_1')).toBe(true)
    expect(matches('\\W', '-')).toBe(true)
    expect(matches('\\S', ' ')).toBe(false)
  })

  it('supports `*`, `+`, `?`, bounded repetition and alternation', () => {
    expect(matches('a*', '')).toBe(true)
    expect(matches('a*', 'aaaa')).toBe(true)
    expect(matches('a+', '')).toBe(false)
    expect(matches('a+', 'a')).toBe(true)
    expect(matches('ab?c', 'ac')).toBe(true)
    expect(matches('ab?c', 'abc')).toBe(true)
    expect(matches('[0-9]{6}-[0-9]{4}', '559123-4567')).toBe(true)
    expect(matches('[0-9]{6}-[0-9]{4}', '55912-4567')).toBe(false)
    expect(matches('[0-9]{2,4}', '123')).toBe(true)
    expect(matches('[0-9]{2,4}', '1')).toBe(false)
    expect(matches('[0-9]{2,4}', '12345')).toBe(false)
    expect(matches('[0-9]{2,}', '123456')).toBe(true)
    expect(matches('(cat|dog)s?', 'dogs')).toBe(true)
    expect(matches('(cat|dog)s?', 'cow')).toBe(false)
  })

  it('matches one code point at a time, so `.` covers an astral character once', () => {
    expect(matches('.', '😀')).toBe(true)
    expect(matches('..', '😀')).toBe(false)
  })

  it('refuses the constructs the language does not support, naming the reason', () => {
    expect(refusal('^abc')).toContain('anchors are not needed')
    expect(refusal('abc$')).toContain('anchors are not needed')
    expect(refusal('(a)\\1')).toContain('backreferences are not supported')
    expect(refusal('(?=a)')).toContain('lookaround')
    expect(refusal('(?:a)')).toContain('lookaround')
    expect(refusal('(a')).toContain('group is not closed')
    expect(refusal('[a')).toContain('character class is not closed')
    expect(refusal('[]')).toContain('character class is not closed')
    expect(refusal('*a')).toContain('has nothing before it')
    expect(refusal('a**')).toContain('quantifier follows another quantifier')
    expect(refusal('a{2,1}')).toContain('ends before it starts')
    expect(refusal('a{x}')).toContain('repetition needs a number')
    expect(refusal('a{2')).toContain('repetition must be')
    expect(refusal('[z-a]')).toContain('ends before it starts')
    expect(refusal('[\\d]')).toContain('not supported inside a character class')
    expect(refusal('')).toContain('the pattern is empty')
  })

  it(`refuses a repetition above ${MAX_PATTERN_REPEAT} and a pattern above ${MAX_PATTERN_STATES} states`, () => {
    expect(refusal(`a{${MAX_PATTERN_REPEAT + 1}}`)).toContain(`may not exceed ${MAX_PATTERN_REPEAT}`)
    expect(refusal('a'.repeat(MAX_PATTERN_STATES + 1))).toContain(`the limit is ${MAX_PATTERN_STATES}`)
    // The limit is inclusive: a pattern that compiles to exactly the limit is
    // still accepted, so the check did not move the boundary.
    expect(() => compilePathPattern('a'.repeat(MAX_PATTERN_STATES - 1))).not.toThrow()
  })

  it('refuses a nested repetition while compiling, rather than exhausting the heap', () => {
    // `{n}` nesting multiplies before the whole AST is expanded: this shape is
    // 10^9 states if the limit is only checked after compilation. The limit is
    // checked as each instruction is pushed, so the refusal is immediate.
    const started = Date.now()
    expect(refusal('((a{1000}){1000}){1000}')).toContain(`the limit is ${MAX_PATTERN_STATES}`)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('refuses an expansion that visits more nodes than the work budget, even when it pushes no states', () => {
    // Every node here is empty, so the state count stays at one; only the
    // number of nodes visited grows, and that is bounded too.
    expect(refusal('((){1000}){1000}')).toContain('expands to more than')
  })

  it('is linear in the value: a hostile value against a nested-quantifier pattern finishes quickly', () => {
    // A backtracking engine takes exponential time on this shape; the NFA
    // simulation takes O(len × states). 20,000 characters is far past any path
    // segment a proxy would see, and the assertion is that it returns at all.
    const pattern = compilePathPattern('(a+)+b')
    const hostile = 'a'.repeat(20_000)
    const started = Date.now()
    expect(pattern.test(hostile)).toBe(false)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})
