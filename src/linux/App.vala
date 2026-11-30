class BrowserTab : Gtk.Box {
    private R2Session? session;
    private WebKit.WebView web = new WebKit.WebView ();
    private Settings? settings;
    private Uri? server;
    public string title { get; private set; }
    private string theme = "default";
    private ulong ready_handler;
    private ulong failure_handler;
    private ulong policy_handler;
    private ulong load_handler;

    private BrowserTab (string title) {
        Object (orientation: Gtk.Orientation.VERTICAL, spacing: 0);
        this.title = title;
        web.vexpand = true;
        append (web);
        policy_handler = web.decide_policy.connect ((decision, type) => {
            if (type == WebKit.PolicyDecisionType.NAVIGATION_ACTION || type == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION) {
                var navigation = (WebKit.NavigationPolicyDecision) decision;
                string uri = navigation.get_navigation_action ().get_request ().get_uri ();
                if (uri != "about:blank" && !is_same_server (parse_server_url (uri))) {
                    decision.ignore ();
                    return true;
                }
            }
            return false;
        });
        load_handler = web.load_changed.connect ((event) => { if (event == WebKit.LoadEvent.FINISHED) apply_theme (); });
    }

    public BrowserTab.for_file (App app, Gtk.Window parent, string path, Settings settings) throws Error {
        this (path == "-" ? "Untitled" : Path.get_basename (path));
        this.settings = settings;
        session = new R2Session ();
        ready_handler = session.ready.connect ((uri) => {
            web.load_uri (uri);
        });
        failure_handler = session.failed.connect ((message) => {
            app.show_error (parent, message);
        });
        try { session.start (path, settings); } catch (Error e) { stop (); throw e; }
        server = parse_server_url ("http://127.0.0.1:%u/".printf (session.port));
    }

    public BrowserTab.for_server (Uri server) {
        this (server_label (server));
        this.server = server;
        web.load_uri (server.to_string ());
    }

    private bool is_same_server (Uri? url) {
        return server != null && url != null && same_server (server, url);
    }

    public string? local_web_url (Uri url) {
        return settings != null && is_same_server (url) ? server_path (server, "/" + settings.ui + "/") : null;
    }

    public void stop () {
        if (ready_handler != 0) { session.disconnect (ready_handler); ready_handler = 0; }
        if (failure_handler != 0) { session.disconnect (failure_handler); failure_handler = 0; }
        if (policy_handler != 0) { web.disconnect (policy_handler); policy_handler = 0; }
        if (load_handler != 0) { web.disconnect (load_handler); load_handler = 0; }
        web.stop_loading ();
        session?.stop ();
    }
    public void reload () { web.reload (); }
    public void change_zoom (double factor) { web.set_zoom_level ((web.get_zoom_level () * factor).clamp (0.25, 5.0)); }
    public void reset_zoom () { web.set_zoom_level (1.0); }
    public void change_url (Gtk.Window parent) {
        if (server == null) return;
        var dialog = new Gtk.Dialog.with_buttons ("Open URL", parent, Gtk.DialogFlags.MODAL,
            "Cancel", Gtk.ResponseType.CANCEL, "Open", Gtk.ResponseType.ACCEPT);
        var entry = new Gtk.Entry ();
        entry.width_chars = 64;
        entry.text = web.get_uri () ?? server.to_string ();
        entry.activates_default = true;
        dialog.set_default_response (Gtk.ResponseType.ACCEPT);
        dialog.get_content_area ().append (entry);
        dialog.response.connect ((response) => {
            if (response == Gtk.ResponseType.ACCEPT) {
                var url = parse_server_url (entry.text);
                if (is_same_server (url)) web.load_uri (url.to_string ());
            }
            dialog.destroy ();
        });
        dialog.present ();
    }
    public void change_ui (string ui, App app, Gtk.Window parent) {
        if (server == null) return;
        if (settings != null && settings.root != null && !FileUtils.test (Path.build_filename (settings.root, ui, "index.html"), FileTest.IS_REGULAR)) {
            app.show_error (parent, "Build the %s web UI and rebuild this app, or set R2_WEBUI_ROOT to a directory containing it.".printf (ui));
            return;
        }
        web.load_uri (server_path (server, "/" + ui + "/"));
    }
    public void change_theme (string name) { theme = name; apply_theme (); }
    private void apply_theme () {
        string css = "";
        if (theme == "light") css = ":root{color-scheme:light;--bg:#f4f5f7!important;--pane:#fff!important;--fg:#20242b!important;--dim:#687180!important;--sel:#dce4ed!important;--bd:#c6cbd3!important}";
        if (theme == "dark") css = ":root{color-scheme:dark;--bg:#0d0f12!important;--pane:#15181d!important;--fg:#c9d1d9!important;--dim:#5c6370!important;--sel:#2a2f38!important;--bd:#262a31!important}";
        string script = "var s=document.getElementById('r2-native-theme');if(!s){s=document.createElement('style');s.id='r2-native-theme';document.head.appendChild(s)}s.textContent='" + css + "'";
        web.evaluate_javascript.begin (script, -1, null, null, null, (obj, res) => {
            try { web.evaluate_javascript.end (res); } catch (Error e) { }
        });
    }
}

class BrowserWindow : Gtk.ApplicationWindow {
    private Gtk.Notebook tabs = new Gtk.Notebook ();
    private Menu window_menu = new Menu ();
    public bool closed { get; private set; }

    public BrowserWindow (App app) {
        Object (application: app, title: "radare2", default_width: 1200, default_height: 800);
        tabs.scrollable = true;
        tabs.hexpand = tabs.vexpand = true;
        var select_action = new SimpleAction ("tab", VariantType.INT32);
        select_action.activate.connect ((value) => {
            int index = value.get_int32 ();
            if (index >= 0 && index < tabs.get_n_pages ()) tabs.set_current_page (index);
        });
        add_action (select_action);
        tabs.page_added.connect (update_window_menu);
        tabs.page_removed.connect (update_window_menu);
        var menu = new Menu ();
        var app_menu = app.menubar;
        for (int i = 0; i < app_menu.get_n_items (); i++)
            menu.append_item (new MenuItem.from_model (app_menu, i));
        menu.append_submenu ("Window", window_menu);
        var content = new Gtk.Box (Gtk.Orientation.VERTICAL, 0);
        content.append (new Gtk.PopoverMenuBar.from_model (menu));
        content.append (tabs);
        set_child (content);
        var drop = new Gtk.DropTarget (typeof (Gdk.FileList), Gdk.DragAction.COPY);
        drop.propagation_phase = Gtk.PropagationPhase.CAPTURE;
        drop.drop.connect ((value, x, y) => {
            var files = (Gdk.FileList) value.get_boxed ();
            foreach (var file in files.get_files ()) {
                if (file.get_path () == null) continue;
                Idle.add (() => { app.choose (this, file); return Source.REMOVE; });
                return true;
            }
            return false;
        });
        ((Gtk.Widget) this).add_controller (drop);
        close_request.connect (() => { stop (); return false; });
    }
    private void update_window_menu () {
        int count = tabs.get_n_pages ();
        while (window_menu.get_n_items () > count) window_menu.remove (window_menu.get_n_items () - 1);
        for (int i = window_menu.get_n_items (); i < count; i++)
            window_menu.append ("Select Tab %d".printf (i + 1), "win.tab(%d)".printf (i));
    }
    public void add_tab (BrowserTab tab) {
        var label = new Gtk.Box (Gtk.Orientation.HORIZONTAL, 6);
        label.append (new Gtk.Label (tab.title));
        var close = new Gtk.Button.from_icon_name ("window-close-symbolic");
        close.has_frame = false;
        close.tooltip_text = "Close tab";
        close.clicked.connect (() => close_tab (tab));
        label.append (close);
        int page = tabs.append_page (tab, label);
        tabs.set_tab_reorderable (tab, true);
        tabs.set_current_page (page);
    }
    private void close_tab (BrowserTab tab) {
        tab.stop ();
        tabs.remove_page (tabs.page_num (tab));
        if (tabs.get_n_pages () == 0) { closed = true; destroy (); }
    }
    public void close_current () {
        var tab = tabs.get_nth_page (tabs.get_current_page ()) as BrowserTab;
        if (tab != null) close_tab (tab);
    }
    public BrowserTab? current_tab () { return tabs.get_nth_page (tabs.get_current_page ()) as BrowserTab; }
    public string? local_web_url (Uri url) {
        for (int i = 0; i < tabs.get_n_pages (); i++) {
            string? local_url = ((BrowserTab) tabs.get_nth_page (i)).local_web_url (url);
            if (local_url != null) return local_url;
        }
        return null;
    }
    public void toggle_fullscreen () {
        if (is_fullscreen ()) unfullscreen ();
        else fullscreen ();
    }
    public void stop () {
        closed = true;
        for (int i = 0; i < tabs.get_n_pages (); i++) ((BrowserTab) tabs.get_nth_page (i)).stop ();
    }
}

class RemoteServerDialog : Gtk.Dialog {
    private Gtk.StringList options = new Gtk.StringList ({ "Custom URL" });
    private Gtk.DropDown choices;
    private Gtk.Entry entry = new Gtk.Entry ();
    private Cancellable cancel = new Cancellable ();
    private GenericArray<R2AgentSession> sessions = new GenericArray<R2AgentSession> ();

    public signal void server_selected (Uri url, bool from_agent);

    public RemoteServerDialog (App app, BrowserWindow? parent) {
        Object (title: "Open Remote Server", application: app, transient_for: parent,
            modal: true, destroy_with_parent: true);
        add_button ("Cancel", Gtk.ResponseType.CANCEL);
        add_button ("Connect", Gtk.ResponseType.ACCEPT);
        set_default_response (Gtk.ResponseType.ACCEPT);
        var content = get_content_area ();
        content.spacing = 8;
        content.set_margin_start (12);
        content.set_margin_end (12);
        content.set_margin_top (12);
        content.set_margin_bottom (12);
        content.append (new Gtk.Label ("Choose a local radare2 session or enter a server URL."));
        choices = new Gtk.DropDown (options, null);
        content.append (choices);
        entry.width_chars = 50;
        entry.placeholder_text = "http://server:9090/";
        entry.activates_default = true;
        content.append (entry);
        set_focus (entry);
        choices.notify["selected"].connect (update_choice);
        response.connect (respond);
    }

    public async void discover () {
        sessions = yield R2AgentSession.list (cancel);
        if (!cancel.is_cancelled ())
            for (uint i = 0; i < sessions.length; i++) options.append (sessions[i].label);
    }

    protected override void unmap () {
        cancel.cancel ();
        base.unmap ();
    }

    private void update_choice () {
        entry.sensitive = choices.selected == 0;
        if (entry.sensitive) entry.grab_focus ();
    }

    private void respond (int id) {
        if (id == Gtk.ResponseType.ACCEPT) {
            uint choice = choices.selected;
            bool from_agent = choice > 0 && choice <= sessions.length;
            Uri? url = from_agent ? sessions[choice - 1].url : parse_server_url (entry.text);
            if (url == null) {
                ((App) application).show_error (this, "Enter a complete URL beginning with http:// or https://.");
                return;
            }
            server_selected (url, from_agent);
        }
        destroy ();
    }
}

class App : Gtk.Application {
    private weak BrowserWindow? last_window;
    public App () { Object (application_id: "org.radare.r2webui", flags: ApplicationFlags.HANDLES_OPEN); }
    protected override void startup () {
        base.startup ();
        var new_action = new SimpleAction ("new", null);
        new_action.activate.connect (() => open_path (null));
        add_action (new_action);
        set_accels_for_action ("app.new", { "<Primary>n" });
        var open_action = new SimpleAction ("open", null);
        open_action.activate.connect (() => choose (active_window, null, false));
        add_action (open_action);
        set_accels_for_action ("app.open", { "<Primary>o" });
        var tab_action = new SimpleAction ("open-tab", null);
        tab_action.activate.connect (() => choose (active_window));
        add_action (tab_action);
        set_accels_for_action ("app.open-tab", { "<Primary>t" });
        var remote_action = new SimpleAction ("open-remote", null);
        remote_action.activate.connect (() => choose_server (active_window as BrowserWindow));
        add_action (remote_action);
        set_accels_for_action ("app.open-remote", { "<Primary><Shift>o" });
        var close_action = new SimpleAction ("close", null);
        close_action.activate.connect (() => {
            var window = active_window as BrowserWindow;
            if (window != null) window.close_current ();
        });
        add_action (close_action);
        set_accels_for_action ("app.close", { "<Primary>w" });
        var quit_action = new SimpleAction ("quit", null);
        quit_action.activate.connect (() => quit ());
        add_action (quit_action);
        set_accels_for_action ("app.quit", { "<Primary>q" });
        var reload_action = new SimpleAction ("reload", null);
        reload_action.activate.connect (() => selected ()?.reload ());
        add_action (reload_action);
        set_accels_for_action ("app.reload", { "<Primary>r", "F5" });
        var zoom_in_action = new SimpleAction ("zoom-in", null);
        zoom_in_action.activate.connect (() => selected ()?.change_zoom (1.1));
        add_action (zoom_in_action);
        set_accels_for_action ("app.zoom-in", { "<Primary>plus", "<Primary>equal", "<Primary>KP_Add" });
        var zoom_out_action = new SimpleAction ("zoom-out", null);
        zoom_out_action.activate.connect (() => selected ()?.change_zoom (1.0 / 1.1));
        add_action (zoom_out_action);
        set_accels_for_action ("app.zoom-out", { "<Primary>minus", "<Primary>KP_Subtract" });
        var reset_zoom_action = new SimpleAction ("reset-zoom", null);
        reset_zoom_action.activate.connect (() => selected ()?.reset_zoom ());
        add_action (reset_zoom_action);
        set_accels_for_action ("app.reset-zoom", { "<Primary>0", "<Primary>KP_0" });
        var fullscreen_action = new SimpleAction ("fullscreen", null);
        fullscreen_action.activate.connect (() => (active_window as BrowserWindow)?.toggle_fullscreen ());
        add_action (fullscreen_action);
        set_accels_for_action ("app.fullscreen", { "<Primary>f" });
        var url_action = new SimpleAction ("url", null);
        url_action.activate.connect (() => { if (active_window != null) selected ()?.change_url (active_window); });
        add_action (url_action);
        set_accels_for_action ("app.url", { "<Primary>l" });
        var ui_action = new SimpleAction ("ui", VariantType.STRING);
        ui_action.activate.connect ((value) => { if (active_window != null) selected ()?.change_ui (value.get_string (), this, active_window); });
        add_action (ui_action);
        var theme_action = new SimpleAction ("theme", VariantType.STRING);
        theme_action.activate.connect ((value) => selected ()?.change_theme (value.get_string ()));
        add_action (theme_action);
        var menu = new Menu ();
        var file_menu = new Menu ();
        file_menu.append ("New Window", "app.new");
        file_menu.append ("Open…", "app.open");
        file_menu.append ("Open in New Tab…", "app.open-tab");
        file_menu.append ("Open Remote Server…", "app.open-remote");
        file_menu.append ("Close Tab", "app.close");
        file_menu.append ("Quit", "app.quit");
        menu.append_submenu ("File", file_menu);
        var view_menu = new Menu ();
        view_menu.append ("Reload", "app.reload");
        view_menu.append ("Open URL…", "app.url");
        view_menu.append ("Toggle Full Screen", "app.fullscreen");
        view_menu.append ("Zoom In", "app.zoom-in");
        view_menu.append ("Zoom Out", "app.zoom-out");
        view_menu.append ("Actual Size", "app.reset-zoom");
        var ui_menu = new Menu ();
        ui_menu.append ("Tiles", "app.ui::t"); ui_menu.append ("Material", "app.ui::m");
        ui_menu.append ("Panels", "app.ui::p"); ui_menu.append ("Enyo", "app.ui::enyo");
        view_menu.append_submenu ("Web UI", ui_menu);
        var theme_menu = new Menu ();
        theme_menu.append ("Web UI Default", "app.theme::default");
        theme_menu.append ("Light", "app.theme::light"); theme_menu.append ("Dark", "app.theme::dark");
        view_menu.append_submenu ("Theme", theme_menu);
        menu.append_submenu ("View", view_menu);
        for (int i = 0; i < 9; i++)
            set_accels_for_action ("win.tab(%d)".printf (i), { "<Primary>%d".printf (i + 1) });
        menubar = menu;
    }
    private BrowserTab? selected () { return (active_window as BrowserWindow)?.current_tab (); }
    protected override void activate () {
        var window = new BrowserWindow (this);
        window.present ();
        open_path (null, window);
    }
    protected override void shutdown () {
        foreach (var window in get_windows ()) {
            var browser = window as BrowserWindow;
            if (browser != null) browser.stop ();
        }
        base.shutdown ();
    }
    protected override void open (File[] files, string hint) {
        BrowserWindow? target = active_window as BrowserWindow ?? last_window;
        foreach (var file in files) {
            string? path = file.get_path ();
            if (path != null) {
                var opened = open_path (path, target);
                if (opened != null) target = opened;
            }
            else show_error (active_window, "Choose a local file.");
        }
    }
    private BrowserWindow? open_path (string? path, BrowserWindow? target = null) {
        BrowserWindow? window = target;
        if (window != null && window.closed) window = null;
        bool created = window == null;
        try {
            var settings = new Settings ();
            if (window == null) window = new BrowserWindow (this);
            string file = path == null ? "-" : Filename.canonicalize (path);
            window.add_tab (new BrowserTab.for_file (this, window, file, settings));
            last_window = window;
            window.present ();
            return window;
        } catch (Error e) {
            if (created && window != null) window.destroy ();
            show_error (created ? active_window : window, e.message);
            return null;
        }
    }
    private void choose_server (BrowserWindow? parent) {
        var dialog = new RemoteServerDialog (this, parent);
        dialog.server_selected.connect ((url, from_agent) => {
            var window = parent != null && !parent.closed ? parent : new BrowserWindow (this);
            window.add_tab (new BrowserTab.for_server (from_agent ? local_session_url (url) : url));
            last_window = window;
            window.present ();
        });
        dialog.present ();
        dialog.discover.begin ();
    }
    private Uri local_session_url (Uri url) {
        foreach (var window in get_windows ()) {
            var browser = window as BrowserWindow;
            string? local_url = browser?.local_web_url (url);
            if (local_url != null) return parse_server_url (local_url) ?? url;
        }
        return url;
    }
    public void choose (Gtk.Window? parent, File? initial_file = null, bool open_in_tab = true) {
        hold ();
        var chooser = new Gtk.FileChooserNative ("Open in radare2", parent, Gtk.FileChooserAction.OPEN, "Open", "Cancel");
        chooser.select_multiple = true;
        chooser.modal = true;
        if (initial_file != null) {
            try {
                if (initial_file.query_file_type (FileQueryInfoFlags.NONE) == FileType.DIRECTORY)
                    chooser.set_current_folder (initial_file);
                else chooser.set_file (initial_file);
            } catch (Error e) { /* Still show the picker if the dropped path disappeared. */ }
        }
        chooser.response.connect ((response) => {
            if (response == Gtk.ResponseType.ACCEPT) {
                BrowserWindow? target = open_in_tab ? parent as BrowserWindow : null;
                var files = chooser.get_files ();
                for (uint i = 0; i < files.get_n_items (); i++) {
                    string? path = ((File) files.get_item (i)).get_path ();
                    if (path != null) {
                        var opened = open_path (path, target);
                        if (open_in_tab && opened != null) target = opened;
                    }
                }
            }
            chooser.destroy ();
            release ();
        });
        chooser.show ();
    }
    public void show_error (Gtk.Window? parent, string text) {
        hold ();
        var dialog = new Gtk.MessageDialog (parent, Gtk.DialogFlags.MODAL, Gtk.MessageType.ERROR, Gtk.ButtonsType.CLOSE, "%s", text);
        dialog.response.connect (() => { dialog.destroy (); release (); });
        dialog.present ();
    }
    public static int main (string[] args) { return new App ().run (args); }
}
