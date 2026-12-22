import { BrandLogo } from "@gp/ui";

export function SiteBrand() {
  return (
    <span className="inline-flex items-center">
      <BrandLogo variant="icon" height={36} tone="auto" decorative className="sm:hidden" />
      <BrandLogo variant="horizontal" height={36} tone="auto" decorative className="hidden sm:block" />
    </span>
  );
}
