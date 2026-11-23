from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from language_control import language_

app = FastAPI()


app.add_middleware(
    CORSMiddleware,
   allow_origins=["http://localhost:8000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=[""
    "*"],
)

@app.get("/find")
def run_speech_reg():
    item = language_()
    return {"text": item}

