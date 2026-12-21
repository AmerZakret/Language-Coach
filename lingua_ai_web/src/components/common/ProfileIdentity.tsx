import { Avatar } from "../ui/avatar";
import { LuganiIcon } from "./LuganiIcon";
import { profileInitials } from "../../utils/profileIdentity";

export function ProfileIdentity({ name }: { name?: string }) {
  const initials = profileInitials(name);
  return <Avatar>{initials ? <bdi>{initials}</bdi> : <LuganiIcon name="user" />}</Avatar>;
}
