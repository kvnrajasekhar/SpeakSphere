from fastapi import FastAPI, status
from fastapi.responses import FileResponse, RedirectResponse
from contextlib import asynccontextmanager
from app.core.config import settings
from app.api.v1 import api_router
from config import settings as runtime_settings

@asynccontextmanager
async def lifespan(app):
    from app.services.confirmation import configure_confirmation
    from app.services.persistence import confirmation_adapter
    configure_confirmation(confirmation_adapter())
    from app.services.projection_dispatcher import dispatcher
    if runtime_settings.DATABASE_BACKEND == 'postgres':
        await dispatcher.start()
    try:
        yield
    finally:
        await dispatcher.close()


def create_app() -> FastAPI:
    app = FastAPI(
        lifespan=lifespan,
        title=settings.PROJECT_NAME,
        version=settings.VERSION,
        description="Multimodal Financial Extraction & Business Validation API for Indian MSMEs",
        openapi_url=f"{settings.API_V1_STR}/openapi.json",
        docs_url=f"{settings.API_V1_STR}/docs",
        redoc_url=f"{settings.API_V1_STR}/redoc",
    )

    from app.core.security import install_security
    install_security(app)

    @app.middleware('http')
    async def recover_projections(request, call_next):
        response = await call_next(request)
        merchant_id = getattr(request.state, 'projection_merchant_id', None)
        if merchant_id:
            from app.services.projection_dispatcher import dispatcher
            dispatcher.wake(merchant_id)
        return response

    from pathlib import Path
    from fastapi.staticfiles import StaticFiles
    dashboard_dist = Path(__file__).resolve().parent.parent / "dashboard" / "dist"
    if dashboard_dist.exists():
        app.mount("/dashboard", StaticFiles(directory=str(dashboard_dist), html=True), name="dashboard")

        @app.get("/workspace", include_in_schema=False)
        async def workspace_entry():
            return FileResponse(dashboard_dist / "index.html")

    # Start the dashboard sign-in journey.
    @app.get("/", include_in_schema=False)
    async def root_redirect():
        return RedirectResponse(
            url="/dashboard/",
            status_code=status.HTTP_307_TEMPORARY_REDIRECT
        )

    # Health check
    @app.get("/health", tags=["Health"])
    async def health_check():
        return {
            "status": "healthy",
            "service": settings.PROJECT_NAME,
            "version": settings.VERSION,
            "database_backend": runtime_settings.DATABASE_BACKEND,
            "default_model": settings.DEFAULT_MODEL,
        }

    # Readiness check (verifies PostgreSQL connectivity when configured)
    @app.get("/ready", tags=["Health"])
    async def readiness_check():
        if runtime_settings.DATABASE_BACKEND == "postgres":
            if not runtime_settings.DATABASE_URL:
                from fastapi import HTTPException
                raise HTTPException(status_code=503, detail="Database URL not configured")
            try:
                import psycopg
                with psycopg.connect(runtime_settings.DATABASE_URL, connect_timeout=3) as conn:
                    conn.execute("SELECT 1").fetchone()
            except Exception:
                from fastapi import HTTPException
                raise HTTPException(status_code=503, detail="Database not ready") from None
        return {"status": "ready", "database": runtime_settings.DATABASE_BACKEND}

    # Mount API routes
    app.include_router(api_router, prefix=settings.API_V1_STR)
    from app.api.v1.live_endpoints import live_voice
    app.add_api_websocket_route('/ws/live', live_voice)

    return app

app = create_app()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
