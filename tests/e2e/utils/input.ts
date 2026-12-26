import Clutter from 'gi://Clutter';

export function create_virtual_device(type: Clutter.InputDeviceType): Clutter.VirtualInputDevice {
    return global.stage.context.get_backend().get_default_seat().create_virtual_device(type);
}
