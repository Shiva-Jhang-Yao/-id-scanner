export function createAppState() {
    return {
        currentFile: null,
        sourceImageInfo: null,
        imageQualityIssues: [],
        pdfPages: [],
        draggedPdfIndex: null
    };
}
