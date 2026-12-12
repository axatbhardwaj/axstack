# Whiteboard defense

For a whole system, PR or change, prepare the reader to answer five questions.

1. How does the main flow work, including data movement and trust boundaries?
2. Which decisions mattered, why, and what alternatives were actually considered?
3. Which state and data structures carry the contract?
4. How does the system respond when a named actor or dependency misbehaves?
5. Where does it fail and how would the user or operator notice?

Ground each answer in the inspected implementation, tests, observations or
recorded design. Label plans separately. Mark missing rationale, actors,
failure handling and untraced boundaries open. State what evidence would close
each gap. Never invent intent.

Close with likely follow-up questions and short supported answers. Within
the word limit preserve the main flow, failures and open gaps. Identify any
parts moved to a separate explanation. Apply independent [review](delivery.md)
even to plain prose.
