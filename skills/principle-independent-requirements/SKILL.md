---
name: principle-independent-requirements
description: Apply when a change crosses a module boundary, interface or shared contract.
user-invocable: false
---

# Independent requirements

Apply Axiomatic Design, separation of concerns and SOLID whenever behavior
crosses a responsibility or interface, because a change made for one goal can
silently break another. Apply within
[contracts](../axstack/references/contracts.md).

- Map each affected requirement to its responsible boundary and observable
  contract, so that coupled responsibilities surface early.
- Check the producer's real output and the consumer's standalone handling each
  on its own side of the contract, because a shared stub or combined pass
  cannot tell which side regressed.
- Verify the joined path as well whenever boundary checks alone leave an
  integration risk, so that mismatched assumptions between sides cannot slip
  through.
- For a material boundary change, the plan or PR needs a counterexample that
  breaks one affected requirement while the others still pass, proving the
  checks can tell the effects apart.
