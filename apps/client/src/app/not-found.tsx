import { ButtonLink } from "@/components/buttons";
import { StatusScreen } from "@/components/statusscreen";

export default function NotFound() {
  return (
    <StatusScreen title="404" text="This page doesn't exist.">
      <ButtonLink href="/">Go home</ButtonLink>
    </StatusScreen>
  );
}
