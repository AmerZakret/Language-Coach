import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { clearOnboardingDraft, clearPendingDestination, peekPendingDestination } from "./entry";

/*
 * Entry screens are never shown to an existing session (registered or guest).
 * A destination recorded just before sign-in or guest entry is honoured once,
 * after validation against trusted internal routes.
 */
export function EntryRedirect() {
  const [destination] = useState(peekPendingDestination);
  useEffect(() => {
    clearPendingDestination();
    clearOnboardingDraft();
  }, []);
  return <Navigate to={destination} replace />;
}
