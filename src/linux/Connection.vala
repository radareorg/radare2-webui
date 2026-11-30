Uri? parse_server_url (string address) {
    try {
        var url = Uri.parse (address.strip (), UriFlags.ENCODED);
        string? host = url.get_host ();
        if ((url.get_scheme () != "http" && url.get_scheme () != "https") ||
            host == null || host == "" || host.contains ("\\") || url.get_port () == 0)
            return null;
        return url;
    } catch (UriError e) {
        return null;
    }
}

private int effective_port (Uri url) {
    int port = url.get_port ();
    return port >= 0 ? port : (url.get_scheme () == "https" ? 443 : 80);
}

bool same_server (Uri server, Uri url) {
    return server.get_scheme () == url.get_scheme () &&
        server.get_host ().ascii_casecmp (url.get_host ()) == 0 &&
        effective_port (server) == effective_port (url);
}

string server_label (Uri url) {
    string host = url.get_host ();
    if (host.contains (":")) host = "[" + host + "]";
    return url.get_port () < 0 ? host : "%s:%d".printf (host, url.get_port ());
}

string server_path (Uri url, string path) {
    return Uri.join (UriFlags.ENCODED, url.get_scheme (), url.get_userinfo (), url.get_host (),
        url.get_port (), path, null, null);
}

class R2AgentSession : Object {
    public Uri url { get; private set; }
    public string label { get; private set; }

    private R2AgentSession (Uri url, string file) {
        this.url = url;
        label = server_label (url);
        if (file != "")
            label += " — " + (file.contains ("://") ? file : Path.get_basename (file));
    }

    private static string string_field (Json.Object record, string name) {
        unowned Json.Node? field = record.get_member (name);
        if (field == null || field.get_node_type () != Json.NodeType.VALUE ||
            field.get_value_type () != typeof (string)) return "";
        return field.get_string () ?? "";
    }

    public static GenericArray<R2AgentSession> parse_list (string output) {
        var sessions = new GenericArray<R2AgentSession> ();
        var parser = new Json.Parser ();
        try { parser.load_from_data (output); } catch (Error e) { return sessions; }
        unowned Json.Node? root = parser.get_root ();
        if (root == null || root.get_node_type () != Json.NodeType.ARRAY) return sessions;
        unowned Json.Array records = root.get_array ();
        for (uint i = 0; i < records.get_length (); i++) {
            unowned Json.Node record = records.get_element (i);
            if (record.get_node_type () != Json.NodeType.OBJECT) continue;
            unowned Json.Object fields = record.get_object ();
            string address = string_field (fields, "uri").strip ();
            if (address.ascii_down ().has_prefix ("r2web://")) address = "http" + address.substring (5);
            var url = parse_server_url (address);
            if (url == null) continue;
            string host = url.get_host ();
            if (host == "0.0.0.0") host = "127.0.0.1";
            if (host == "::") host = "::1";
            string path = url.get_path ();
            if (path.has_suffix ("/cmd/")) path = path.substring (0, path.length - 4);
            else if (path.has_suffix ("/cmd")) path = path.substring (0, path.length - 3);
            else if (path == "") path = "/";
            url = Uri.build (UriFlags.ENCODED, url.get_scheme (), url.get_userinfo (), host,
                url.get_port (), path, url.get_query (), url.get_fragment ());
            sessions.add (new R2AgentSession (url, string_field (fields, "file")));
        }
        sessions.sort ((a, b) => a.label.collate (b.label));
        return sessions;
    }

    public static async GenericArray<R2AgentSession> list (Cancellable cancel) {
        try {
            cancel.set_error_if_cancelled ();
            var child = new Subprocess (SubprocessFlags.STDOUT_PIPE | SubprocessFlags.STDERR_SILENCE, "r2agent", "-Lj");
            uint timeout = 0;
            timeout = Timeout.add_seconds (5, () => { timeout = 0; cancel.cancel (); return Source.REMOVE; });
            try {
                string? output;
                yield child.communicate_utf8_async (null, cancel, out output, null);
                if (child.get_successful () && output != null) return parse_list (output);
            } catch (Error e) {
                child.force_exit ();
            } finally {
                if (timeout != 0) Source.remove (timeout);
            }
        } catch (Error e) {
            // r2agent is optional; the custom URL remains available.
        }
        return new GenericArray<R2AgentSession> ();
    }
}
