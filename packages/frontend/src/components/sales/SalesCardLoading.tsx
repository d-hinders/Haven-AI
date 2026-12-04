'use client'

import { Card } from '@/components/ui/Card'
import { Skeleton } from '@/components/ui/Skeleton'

/**
 * A Sales card while its read is in flight: the card's own header, so the
 * title does not move when the answer lands, over three text skeletons in the
 * status container the design system asks for (§ Skeletons). One shape for the
 * Products list, the By product card above it and the Payers tab (#5137).
 */
export function SalesCardLoading({
  title,
  description,
  label,
  testId,
}: {
  title: string
  description: string
  /** The accessible name of the loading status ("Loading products"). */
  label: string
  testId?: string
}) {
  return (
    <Card hover={false} className="overflow-hidden">
      <Card.Header as="h2" title={title} description={description} />
      <div role="status" aria-busy="true" aria-live="polite" aria-label={label} className="space-y-3 p-5" data-testid={testId}>
        <Skeleton variant="text" className="h-4 w-full" />
        <Skeleton variant="text" className="h-4 w-full" />
        <Skeleton variant="text" className="h-4 w-2/3" />
      </div>
    </Card>
  )
}

export default SalesCardLoading
