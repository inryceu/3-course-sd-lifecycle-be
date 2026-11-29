## ADDED Requirements

### Requirement: Concurrent label changes
Attaching or detaching a label SHALL change only that label's link, so concurrent label changes of one card are all kept; attaching an attached label or detaching an absent one SHALL change nothing and publish nothing.

#### Scenario: Two attaches at once
- **WHEN** labels L1 and L2 are attached to the same card at the same time
- **THEN** the card has both labels
