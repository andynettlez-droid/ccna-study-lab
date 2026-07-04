# Lab Template

## Objective

State the one behavior the student must build and prove.

## Student Tasks

1. Read the topology.
2. Configure only the requested behavior.
3. Run the grade command.
4. Fix the outcome until every check passes.

## Grading Contract

This lab is complete only when:

- `netlab up` builds the lab.
- `netlab validate` passes.
- pytest checks in `checks/` pass.
- `netlab down` tears the lab down cleanly.

## SME Review

Cisco syntax and teaching flow require Andrew review before this lab is considered shippable.
