// The type checker, the mut call's receiver place laws: the borrowed-pointer and
// value-struct place walks, the builtin mutator's root check, the array's element
// read as a place step, and the bind-first fix hints.

import { CallExpr, Expr, FieldExpr, IdentExpr, IndexExpr } from "../ast.js";
import { Span } from "../span.js";
import { isFixArray, isHeap, isSlice } from "../types.js";
import { LocalVar } from "./core.js";
import type { CheckerCtor } from "./core.js";

export function WithReceiverPlaceLaws<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The mut call's receiver check: the receiver must resolve to a PLACE —
   * a mutable root binding plus a path whose every step routes the write
   * back to the one heap slot the chain names. The legal steps: a field
   * step (a pointer hop into the same allocation), an index step over a
   * heap `Array` whose element is itself a heap object (the slot holds the
   * element's own pointer, so a write through it lands in the element), and
   * the array's bounds-checked element read spelled as a method call
   * (`items.get(i)` — the same read `items[i]` is, admitted under the same
   * element law). Everything else classifies into one of the refusal
   * carriers. Returns the diagnostic message with its span, or undefined
   * when the receiver is a legal mut place. The span is the DECLARATION
   * when the root is an immutable `let` binding — the message's fix
   * ("change its declaration") lives there, so the diagnostic points where
   * the edit goes; every other carrier keeps the call site. Shapes whose
   * own error already fired at the receiver read (`moved`, unassigned
   * deferred bindings) return undefined so the site keeps its one
   * diagnostic.
   */
  mutReceiverPlaceError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined {
    const tempMessage = (what: string): string =>
      `receiver of a mut call must be a mutable place: ${what} is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.${methodName}();'`;
    const stepMessage = (what: string): string =>
      `receiver path of a mut call cannot go through ${what}: it hands the method a fresh owned copy, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.${methodName}();'); the write lands in the object the collection still references`;

    // Walk the path to its root, judging each step's carrier on the way.
    let object: Expr = recv;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        const index = object as IndexExpr;
        const objType = this.chainTypeOf(index.object);
        if (objType !== undefined && isSlice(objType)) {
          // A slice view's element read comes back by value (the view's
          // words are the region's coordinates, not a slot to route
          // through): the step has no place to borrow.
          return { message: stepMessage(`a slice view's element read ('s[i]')`) };
        }
        if (objType !== undefined && objType.kind === "array" && !isHeap(objType.elem)) {
          // A scalar or string element read is a fresh value: no heap slot
          // for the write to land in.
          return { message: stepMessage(`a scalar element read ('a[i]')`) };
        }
        object = index.object;
        continue;
      }
      if (object.kind === "CallExpr" && this.isArrayGetStep(object as CallExpr)) {
        object = ((object as CallExpr).callee as FieldExpr).object;
        continue;
      }
      break;
    }

    if (object.kind === "IdentExpr") {
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) {
        // A constant receiver: the read answers its static value, but the
        // mut method would write through the shared object the constant
        // names — the const law refuses the write.
        if (this.consts.has(name)) {
          return {
            message: `receiver of a mut call must be a mutable place: '${name}' is a constant — constants are not addressable for writing, and the method writes through the caller's object — bind it first ('let mut c = ${name}; c.${methodName}();')`,
          };
        }
        return undefined; // a type sugar or an already-reported name
      }
      if (local.moved) return undefined; // E0229 fired at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0214 fired at the read
      if (!local.mutable) {
        return {
          message: `receiver of a mut call must be a mutable place: '${name}' is immutable, and the method writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      return undefined;
    }
    if (object.kind === "CallExpr") {
      const call = object as CallExpr;
      // `arr.get(0).grow()` — a method-call STEP that is not the array's
      // element read is the element-read carrier; `make().grow()` — a plain
      // call result — is the temporary carrier. Both refuse; the wording
      // names each one.
      if (call.callee.kind === "FieldExpr") {
        return { message: stepMessage(`a receiver read through a method call`) };
      }
      return { message: tempMessage("a call result") };
    }
    // Every index step the walk met was already classified inside the loop
    // (slice and scalar-element carriers refuse there; the place-shaped ones
    // descended), so the remaining roots are literals and the like.
    return { message: tempMessage("the receiver expression") };
  }

  /**
   * Whether a call expression is the array's element read spelled as a
   * method — `items.get(i)` on a heap-`Array` receiver whose element is a
   * heap object: the one call step whose result is a place (the slot's own
   * pointer). The receiver type decides: the builtin surface is keyed on
   * the `Array` receiver kind, and a user method of the same name on
   * another type never rides this walk (its receiver would have to be an
   * array, and arrays expose no user-method surface).
   */
  isArrayGetStep(call: CallExpr): boolean {
    if (call.callee.kind !== "FieldExpr") return false;
    if ((call.callee as FieldExpr).field !== "get") return false;
    if (call.args.length !== 1) return false;
    const objType = this.chainTypeOf((call.callee as FieldExpr).object);
    return objType !== undefined && objType.kind === "array" && isHeap(objType.elem);
  }

  /**
   * The mut call's receiver check for a VALUE-STRUCT receiver: the group has
   * no pointer, so the write-back routes member-wise through the place. The
   * legal shapes: a mutable root binding of the value-struct type (or of a
   * fixed array of them), field steps over group bindings, literal-index
   * steps over fixed arrays, and — once the chain's head is a heap object —
   * any field path over that object's inline words. Everything else refuses
   * with the same voices the pointer-ABI law uses (the root laws identical —
   * the immutable-`let` refusal with its declaration span and the constant
   * root's no-place refusal with them; a step whose carrier hands back a
   * fresh value names the bind-first fix).
   */
  mutValueReceiverPlaceError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined {
    const tempMessage = (what: string): string =>
      `receiver of a mut call must be a mutable place: ${what} is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.${methodName}();'`;
    const stepMessage = (what: string): string =>
      `receiver path of a mut call cannot go through ${what}: it hands the method a fresh copy of the members, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.${methodName}();'); the write lands back in the place the binding still names`;

    let object: Expr = recv;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        const index = object as IndexExpr;
        const objType = this.chainTypeOf(index.object);
        if (objType === undefined || !isFixArray(objType)) {
          return {
            message: stepMessage(
              objType !== undefined && isSlice(objType)
                ? `a slice view's element read ('s[i]')`
                : `an element read ('a[i]')`,
            ),
          };
        }
        object = index.object;
        continue;
      }
      break;
    }
    if (object.kind === "IdentExpr") {
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) {
        // A constant receiver rides the pointer-ABI law's root voice: the
        // read answers the constant's static value, and the write-back has
        // no place to land in — the const law refuses the write.
        if (this.consts.has(name)) {
          return {
            message: `receiver of a mut call must be a mutable place: '${name}' is a constant — constants are not addressable for writing, and the method writes through the caller's object — bind it first ('let mut c = ${name}; c.${methodName}();')`,
          };
        }
        return undefined; // a type sugar or an already-reported name
      }
      if (local.moved) return undefined; // E0229 fired at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0214 fired at the read
      if (!local.mutable) {
        return {
          message: `receiver of a mut call must be a mutable place: '${name}' is immutable, and the method writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      return undefined;
    }
    if (object.kind === "CallExpr") {
      return { message: tempMessage("a call result") };
    }
    return { message: tempMessage("the receiver expression") };
  }

  /**
   * The one mutability law's receiver check for builtin mutators: the write
   * goes through the binding, so the receiver's ROOT binding decides — a
   * `let` root refuses with the mut-self voice naming the method, a root
   * that is not a binding refuses as the lost-write temporary. Field and
   * index steps descend to the root (a builtin mutator takes the receiver
   * by value and writes through the shared object, so `grid[i].push(v)` is
   * a real write wherever the object lives — unlike the borrowed mut-self
   * receiver, which cannot ride an index step at all). The immutable-`let`
   * refusal's span is the DECLARATION (the message's fix lives there); the
   * lost-write temporary keeps the call site. Shapes whose own error already
   * fired at the receiver read (`moved`, unassigned deferred bindings)
   * return undefined so the site keeps its one diagnostic.
   */
  mutatorReceiverError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined {
    let object: Expr = recv;
    while (object.kind === "FieldExpr" || object.kind === "IndexExpr") {
      object =
        object.kind === "FieldExpr"
          ? (object as FieldExpr).object
          : (object as IndexExpr).object;
    }
    if (object.kind !== "IdentExpr") {
      return {
        message: `receiver of a mut call must be a mutable place: the receiver is a fresh value whose only reference dies at the end of the statement, so '${methodName}' would write into a value nobody observes — bind it first: 'let mut c = <receiver>; c.${methodName}(...);'`,
      };
    }
    const name = (object as IdentExpr).name;
    const local = this.lookupLocal(name);
    if (local === undefined) {
      // A constant root: the mutator would write through the shared object
      // the constant names — the const law refuses the write.
      if (this.consts.has(name)) {
        return {
          message: `receiver of a mut call must be a mutable place: '${name}' is a constant — constants are not addressable for writing, and '${methodName}' writes through the caller's object — bind it first ('let mut c = ${name}; c.${methodName}();')`,
        };
      }
      return undefined; // a type sugar or an already-reported name
    }
    if (local.moved) return undefined; // E0229 fired at the receiver read
    if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0214 fired at the read
    if (!local.mutable) {
      return {
        message: `receiver of a mut call must be a mutable place: '${name}' is immutable, and '${methodName}' writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
        ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
      };
    }
    return undefined;
  }

  /**
   * The fix clause for an immutable root binding, by binding kind: a `let`
   * changes its own declaration, a parameter declares `mut` on the header,
   * a `for` variable declares the loop binding `for mut`. The same voice
   * `immutableAssignHint` speaks for the whole-binding assignment law.
   */
  mutableBindingHint(name: string, local: LocalVar): string {
    if (local.letStmt !== undefined) return `change its declaration to 'let mut ${name}'`;
    if (local.isParameter === true) return `declare the parameter 'mut ${name}: ...' keeping its type`;
    return `declare the loop binding 'for mut ${name}'`;
  }

};
}
