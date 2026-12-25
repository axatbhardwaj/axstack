# Independent requirements

Use Axiomatic Design, separation of concerns and relevant SOLID principles
when behavior crosses a responsibility or interface, because a change for one
requirement can silently break another.

Map each affected requirement to its responsible boundary and observable
contract. Check the provider's actual output and the consumer's independent
handling at their respective boundaries, so that a shared mock or joint green
result cannot conceal which requirement failed. Verify the joined path as
well when the contract alone leaves an integration risk.

For a material boundary change, use a counterexample that breaks one affected
requirement while the others still pass, so that the plan or PR shows the
checks can distinguish the effects.
