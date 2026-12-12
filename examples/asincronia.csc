async fn obtenerTitulo(): Promise<string> {
    return "CraftScript v0.4";
}

struct ApiCliente {
    baseUrl: string;

    async fn fetchData(endpoint: string): Promise<string> {
        return `Respuesta de ${this.baseUrl}${endpoint}`;
    }
}

async fn ejecutar(): Promise<void> {
    const titulo = await obtenerTitulo();
    const cliente = ApiCliente { baseUrl: "https://api.craft.dev" };
    const datos = await cliente.fetchData("/status");

    print(`Título: ${titulo}`);
    print(`API: ${datos}`);
}

ejecutar();
