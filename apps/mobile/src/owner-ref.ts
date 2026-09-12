/**
 * Which household a queued pet or location belongs to.
 *
 * There are two answers and they are not interchangeable. A household captured
 * at a doorstep has no server id until the queue drains — possibly hours
 * later — so an animal recorded in the same visit points at the OPERATION that
 * will create it. A household already in the register is named by its id.
 *
 * The app only ever knew the first, because capture was the only way in. Now
 * that the Pets tab can start from an animal, the second is reachable too, and
 * the union is here so neither screen has to carry two optional props and a
 * rule about which to use.
 *
 * `syncOperationSchema` refuses an operation carrying both or neither, and
 * refuses them in different places for the two entities — a pet's owner id
 * lives in its payload and a location's on the operation. That asymmetry is
 * the reason these are two functions rather than one spread.
 */
export type OwnerRef =
  { kind: "draft"; clientOperationId: string } | { kind: "registered"; id: string };

/** The owner fields of a `pet_draft`, where an id belongs in the payload. */
export function petOwnerFields(owner: OwnerRef): {
  ownerClientOperationId?: string;
  ownerId?: string;
} {
  return owner.kind === "draft"
    ? { ownerClientOperationId: owner.clientOperationId }
    : { ownerId: owner.id };
}

/** The owner fields of a `household_location`, where both sit on the operation. */
export function locationOwnerFields(owner: OwnerRef): {
  ownerClientOperationId?: string;
  ownerId?: string;
} {
  return owner.kind === "draft"
    ? { ownerClientOperationId: owner.clientOperationId }
    : { ownerId: owner.id };
}
