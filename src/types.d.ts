type MonitorID = number & { readonly __type: unique symbol };

type WorkspaceID = (number & { readonly __type: unique symbol }) | 0;

type MonitorWorkspaceID = [monitor: MonitorID, workspace: WorkspaceID];

type SignalID = number;

type WindowId = number;
