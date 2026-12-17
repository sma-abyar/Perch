const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
    const { Windows } = ctx.services;

    ctx.AddWindow({
        id: "perch",
        title: "Perch",
        width: 376,
        height: 44,
        minWidth: 320,
        minHeight: 44,
        resizable: false,
        alwaysOnTop: true,
        frameless: true,
        transparent: true,
        clickThrough: false,
        render: (view) => {
            return view.Memo("perch-minimal", "v1", () =>
                ui.row(
                    {
                        w: "full",
                        h: 44,
                        px: 14,
                        align: "center",
                        gap: 8,
                        fill: ui.hex("#191919"),
                        border: ui.hex("#303030"),
                        radius: 20,
                        color: ui.hex("#F3F3F3"),
                    },
                    [ui.text("Perch", { weight: "semibold" })]
                )
            );
        },
        onClose: () => {},
    });

    ctx.AddCommand({
        id: "open",
        title: "Perch: Show Perch",
        description: "Open the Perch session overview window",
        run: () => {
            Windows.Open("perch");
        },
    });
});
