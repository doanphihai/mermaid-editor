/// Minimal structural type for the subset of mermaid themeVariables we set.
/// Kept local so the theme module and the render harness agree without
/// pulling mermaid's full (very large) type surface into the build.
export interface MermaidThemeVariables {
  background?: string;
  mainBkg?: string;
  nodeBorder?: string;
  textColor?: string;
  lineColor?: string;
  tertiaryColor?: string;
  edgeLabelBackground?: string;
  primaryColor?: string;
  primaryBorderColor?: string;
  primaryTextColor?: string;
  secondaryColor?: string;
  tertiaryColorBorder?: string;
  [key: string]: string | undefined;
}