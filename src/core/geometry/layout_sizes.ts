import Mtk from 'gi://Mtk';

export const GAP_UNIT = 4;

export class LayoutSizes {
    private gap_inner_setting = 0;
    private gap_outer_setting = 0;
    private column_size_setting = 32;
    private row_size_setting = 32;

    constructor(private scale_: number) {}

    get scale(): number {
        return this.scale_;
    }

    get gap_inner(): number {
        return this.gap_inner_setting * GAP_UNIT * this.scale_;
    }

    get gap_inner_half(): number {
        return this.gap_inner / 2;
    }

    get gap_outer(): number {
        return this.gap_outer_setting * GAP_UNIT * this.scale_;
    }

    get column_size(): number {
        return this.column_size_setting * this.scale_;
    }

    get row_size(): number {
        return this.row_size_setting * this.scale_;
    }

    outer_area(work_area: Mtk.Rectangle): Mtk.Rectangle {
        const gap = this.gap_outer;
        return new Mtk.Rectangle({
            x: work_area.x + gap,
            y: work_area.y + gap,
            width: work_area.width - gap * 2,
            height: work_area.height - gap * 2,
        });
    }

    set_gap_inner(gap: number): number {
        const before = this.gap_inner;
        this.gap_inner_setting = gap;
        return this.gap_inner - before;
    }

    set_gap_outer(gap: number): number {
        const before = this.gap_outer;
        this.gap_outer_setting = gap;
        return this.gap_outer - before;
    }

    set_column_size(size: number) {
        this.column_size_setting = size;
    }

    set_row_size(size: number) {
        this.row_size_setting = size;
    }

    set_scale(scale: number): number {
        const before = this.gap_outer;
        this.scale_ = scale;
        return this.gap_outer - before;
    }
}
