/** Public metadata shape shared by the build-selected desktop runtime adapters.
 * This describes a runtime report, not package or signature attestation.
 */
export interface DesktopRuntimeIdentity {
 readonly surface: 'desktop';
 readonly appIdentifier: string;
 readonly appVersion: string;
 readonly windowLabel: 'main';
 readonly bundleType: 'app' | 'appimage' | 'deb' | 'rpm' | 'msi' | 'nsis';
}
