declare module 'gi://MetaTest' {
    import type Meta from 'gi://Meta';

    namespace MetaTest {
        class TestMonitor {
            // oxlint-disable-next-line typescript/no-misused-new
            static new(context: Meta.Context, width: number, height: number, refresh_rate: number): TestMonitor;
            destroy(): void;
        }
    }
    export default MetaTest;
}
