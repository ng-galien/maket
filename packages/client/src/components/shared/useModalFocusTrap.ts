import { useEffect, useLayoutEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
	"button:not(:disabled)",
	"[href]",
	"input:not(:disabled)",
	"select:not(:disabled)",
	"textarea:not(:disabled)",
	'[tabindex]:not([tabindex="-1"])',
].join(",");

/** Opens a native modal `<dialog>` with `closedby`, `cancel` handling, focus
 * restoration, and a keyboard-trap fallback for environments without `showModal`. */
export function useNativeModalDialog({
	open,
	dialogRef,
	initialFocusRef,
	onClose,
	closedBy = "any",
}: {
	open: boolean;
	dialogRef: React.RefObject<HTMLDialogElement | null>;
	initialFocusRef?: React.RefObject<HTMLElement | null>;
	onClose: () => void;
	closedBy?: "any" | "closerequest" | "none";
}): void {
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useLayoutEffect(() => {
		const dialog = dialogRef.current;
		if (!open || !dialog) return;
		const returnFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		dialog.setAttribute("closedby", closedBy);
		const nativeModal = typeof dialog.showModal === "function";
		if (nativeModal) {
			if (!dialog.open) dialog.showModal();
		} else {
			dialog.setAttribute("open", "");
		}
		const frame = initialFocusRef
			? requestAnimationFrame(() => initialFocusRef.current?.focus())
			: null;
		const onCancel = (event: Event) => {
			event.preventDefault();
			onCloseRef.current();
		};
		const onKeyDown = (event: KeyboardEvent) =>
			handleModalKeyDown(event, dialog, onCloseRef.current);
		if (nativeModal) {
			dialog.addEventListener("cancel", onCancel);
		} else {
			window.addEventListener("keydown", onKeyDown, true);
		}
		return () => {
			if (frame !== null) cancelAnimationFrame(frame);
			if (nativeModal) {
				dialog.removeEventListener("cancel", onCancel);
				if (dialog.open && typeof dialog.close === "function") dialog.close();
			} else {
				window.removeEventListener("keydown", onKeyDown, true);
				dialog.removeAttribute("open");
			}
			if (returnFocus?.isConnected && document.activeElement !== returnFocus) {
				returnFocus.focus();
			}
		};
	}, [closedBy, dialogRef, initialFocusRef, open]);
}

export function useModalFocusTrap({
	open,
	containerRef,
	initialFocusRef,
	onEscape,
}: {
	open: boolean;
	containerRef: React.RefObject<HTMLElement | null>;
	initialFocusRef: React.RefObject<HTMLElement | null>;
	onEscape: () => void;
}): void {
	const escapeRef = useRef(onEscape);
	escapeRef.current = onEscape;

	useEffect(() => {
		if (!open) return;
		const returnFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		const frame = requestAnimationFrame(() => initialFocusRef.current?.focus());
		const onKeyDown = (event: KeyboardEvent) =>
			handleModalKeyDown(event, containerRef.current, escapeRef.current);
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("keydown", onKeyDown, true);
			if (returnFocus?.isConnected) returnFocus.focus();
		};
	}, [containerRef, initialFocusRef, open]);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// This function is the deliberate keyboard-to-DOM adapter for the modal boundary.
function handleModalKeyDown(
	event: KeyboardEvent,
	container: HTMLElement | null,
	onEscape: () => void,
): void {
	if (event.key === "Escape") {
		event.preventDefault();
		event.stopPropagation();
		event.stopImmediatePropagation();
		onEscape();
		return;
	}
	if (event.key !== "Tab") return;
	const focusable = Array.from(
		container?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
	).filter((element) => element.getAttribute("aria-hidden") !== "true");
	if (focusable.length === 0) {
		event.preventDefault();
		container?.focus();
		return;
	}
	const first = focusable[0];
	const last = focusable.at(-1);
	if (
		(event.shiftKey && document.activeElement === first) ||
		(!event.shiftKey && document.activeElement === last) ||
		!container?.contains(document.activeElement)
	) {
		event.preventDefault();
		(event.shiftKey ? last : first)?.focus();
	}
}
